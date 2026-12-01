"""Phase 4: execution simulator, sizing, exits, ledger accounting, idempotency, recovery."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.collectors.store import session_factory, store_market_rows, upsert_token
from app.models import (
    PaperLedgerEntry,
    PaperOrder,
    PaperPosition,
    PaperTrade,
    PortfolioSnapshot,
    RiskEvent,
    TradingSignal,
    UserSetting,
)
from app.paper.config import PaperConfig
from app.paper.engine import run_cycle, try_entry
from app.paper.exits import evaluate_exit, levels_for_entry
from app.paper.ledger import cash_balance, portfolio, replay_cash
from app.paper.risk import BookState, size_entry
from app.paper.simulator import MarketQuote, simulate_buy, simulate_sell

D = Decimal
MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"
MINT_B = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr"


def quote(price="1", liquidity="100000", age="5") -> MarketQuote:
    return MarketQuote(
        price_usd=None if price is None else D(price),
        liquidity_usd=None if liquidity is None else D(liquidity),
        age_seconds=None if age is None else D(age),
        source="test",
    )


def book(**overrides) -> BookState:
    values = dict(
        cash=D("500"),
        equity=D("500"),
        exposure=D("0"),
        open_positions=0,
        open_token_ids=frozenset(),
        day_start_equity=D("500"),
        daily_pnl=D("0"),
    )
    values.update(overrides)
    return BookState(**values)


# ---------------------------------------------------------------- simulator


def test_buy_fill_includes_price_impact_slippage_and_fees():
    config = PaperConfig()
    fill = simulate_buy(D("50"), quote(price="2", liquidity="100000"), config)
    assert fill.status == "filled"
    # Reserve is half the liquidity: 50 / 50000 = 0.1% impact.
    assert fill.price_impact_pct == D("0.001")
    # Adverse slippage: 50 bps base + 10 bps/s * 1.5 s latency = 65 bps.
    expected_price = D("2") * D("1.001") * D("1.0065")
    assert fill.price == expected_price.quantize(D("1e-18"))
    assert fill.quantity == (D("50") / fill.price).quantize(D("0.000000000001"), rounding="ROUND_DOWN")
    assert fill.price > D("2")
    # Fees: 25 bps swap fee + network fee + priority fee.
    assert fill.fee_usd == D("50") * D("0.0025") + D("0.002") + D("0.02")
    assert D(fill.fee_breakdown["priority_fee_usd"]) == D("0.02")
    assert fill.slippage_usd == (fill.notional_usd - fill.quantity * D("2")).quantize(D("1e-12"))
    assert fill.slippage_usd > 0


def test_buy_is_partially_filled_when_impact_cap_is_reached():
    config = PaperConfig()
    # Reserve 5000, cap 3% -> at most 150 USD fills.
    fill = simulate_buy(D("200"), quote(liquidity="10000"), config)
    assert fill.status == "partial"
    assert fill.notional_usd == D("150")
    assert fill.price_impact_pct == D("0.03")
    assert "partial" in fill.reason


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"price": None}, "missing price"),
        ({"liquidity": None}, "missing liquidity"),
        ({"age": None}, "observation time unknown"),
        ({"age": "600"}, "stale market data"),
    ],
)
def test_buy_is_rejected_without_fresh_complete_data(kwargs, reason):
    fill = simulate_buy(D("50"), quote(**kwargs), PaperConfig())
    assert fill.status == "rejected"
    assert fill.quantity == 0
    assert reason in fill.reason


def test_buy_below_minimum_or_in_a_dust_pool_fails():
    config = PaperConfig()
    assert simulate_buy(D("1"), quote(), config).reason == "order below minimum size"
    # Reserve 100 -> cap 3 USD, below the 5 USD minimum.
    assert simulate_buy(D("50"), quote(liquidity="200"), config).reason == "pool too shallow for the minimum order"


def test_sell_fill_uses_sell_side_liquidity_and_charges_fees():
    config = PaperConfig()
    fill = simulate_sell(D("100"), quote(price="1", liquidity="100000"), config)
    assert fill.status == "filled"
    impact = D("100") / (D("50000") + D("100"))
    assert fill.price == (D("1") * (1 - impact) * (1 - D("0.0065"))).quantize(D("1e-18"))
    assert fill.notional_usd == (D("100") * fill.price).quantize(D("1e-12"))
    assert fill.fee_usd == (fill.notional_usd * D("0.0025")).quantize(D("1e-12")) + D("0.022")
    assert fill.slippage_usd == D("100") - fill.notional_usd


def test_sell_is_partial_when_pool_is_thin():
    fill = simulate_sell(D("1000"), quote(price="1", liquidity="10000"), PaperConfig())
    assert fill.status == "partial"
    assert fill.quantity < D("1000")
    assert fill.price_impact_pct <= D("0.03")


def test_simulator_is_deterministic():
    config = PaperConfig()
    first = simulate_buy(D("40"), quote(), config)
    second = simulate_buy(D("40"), quote(), config)
    assert first == second


# ------------------------------------------------------------ sizing / risk


def test_position_size_follows_risk_per_trade_and_stop_distance():
    decision = size_entry(book(), token_id=1, config=PaperConfig())
    assert decision.allowed
    # 500 * 1% / 15% stop = 33.33...
    assert decision.notional_usd == D("500") * D("0.01") / D("0.15")


def test_position_size_is_capped_by_max_position_size():
    config = PaperConfig(stop_loss_pct=D("0.05"))
    decision = size_entry(book(), token_id=1, config=config)
    # Risk size would be 100; max position is 10% of 500.
    assert decision.notional_usd == D("50")


@pytest.mark.parametrize(
    ("overrides", "reason"),
    [
        ({"open_positions": 5}, "maximum open positions"),
        ({"open_token_ids": frozenset({1})}, "token concentration"),
        ({"daily_pnl": D("-25")}, "daily loss limit"),
        ({"exposure": D("248")}, "maximum portfolio exposure"),
        ({"cash": D("3")}, "not enough cash"),
    ],
)
def test_risk_limits_refuse_entries(overrides, reason):
    decision = size_entry(book(**overrides), token_id=1, config=PaperConfig())
    assert not decision.allowed
    assert any(reason in item for item in decision.reasons)


def test_config_rejects_inconsistent_limits():
    with pytest.raises(ValueError):
        PaperConfig(risk_per_trade_pct=D("0.03"))
    with pytest.raises(ValueError):
        PaperConfig(max_position_pct=D("0.6"))
    with pytest.raises(ValueError):
        PaperConfig(partial_take_profit_pct=D("2"))


# -------------------------------------------------------------------- exits


def _exit(price, *, partial_taken=False, high_water=None, opened_hours_ago=1):
    config = PaperConfig()
    levels = levels_for_entry(D("1"), config)
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    return evaluate_exit(
        price=D(price),
        stop_price=levels.stop_price,
        partial_take_profit_price=levels.partial_take_profit_price,
        take_profit_price=levels.take_profit_price,
        trailing_pct=levels.trailing_stop_pct,
        high_water=D(high_water) if high_water else None,
        partial_taken=partial_taken,
        partial_fraction=config.partial_take_profit_fraction,
        opened_at=now - timedelta(hours=opened_hours_ago),
        now=now,
        max_holding_hours=config.max_holding_hours,
    )


def test_stop_loss_triggers_at_the_stop_price():
    assert _exit("0.85").reason == "stop_loss"
    assert _exit("0.86") is None


def test_take_profit_levels():
    partial = _exit("1.30")
    assert partial.reason == "partial_take_profit"
    assert partial.fraction == D("0.5")
    assert _exit("2.0").reason == "take_profit"
    assert _exit("1.5", partial_taken=True, high_water="1.5") is None


def test_trailing_stop_only_after_partial_take_profit():
    # 20% below a 1.6 high is 1.28.
    assert _exit("1.27", partial_taken=True, high_water="1.6").reason == "trailing_stop"
    assert _exit("1.27", partial_taken=False, high_water="1.6") is None


def test_max_holding_time_exit():
    assert _exit("1.0", opened_hours_ago=73).reason == "max_holding"


# -------------------------------------------------------------- integration


def _seed_market(session, *, mint=MINT, price="0.01", liquidity=200000, at=None, source="pair-1"):
    at = at or datetime.now(timezone.utc)
    store_market_rows(
        session,
        [
            {
                "provider": "dexscreener",
                "source_id": source,
                "mint": mint,
                "symbol": "TEST",
                "price_usd": price,
                "liquidity_usd": liquidity,
                "price_change_24h": 5,
                "quality": "live",
                "observed_at": at,
                "retrieved_at": at,
            }
        ],
    )
    return upsert_token(session, mint, "TEST", None)


def _buy_signal(session, token_id, score=80) -> TradingSignal:
    signal = TradingSignal(token_id=token_id, action="BUY", scores={"score": score, "risk_score": 30})
    session.add(signal)
    session.flush()
    return signal


def _set_state(session, state):
    row = session.scalar(select(UserSetting).where(UserSetting.key == "bot_control"))
    if row is None:
        session.add(UserSetting(key="bot_control", value={"state": state}))
    else:
        row.value = {"state": state}


def _assert_books_reconcile(session, now):
    state = portfolio(session, now)
    ledger_cash = cash_balance(session)
    assert ledger_cash == replay_cash(session)
    assert state.cash == ledger_cash
    assert state.cash >= 0
    marked = sum(
        (p.quantity * p.last_price for p in session.scalars(select(PaperPosition).where(PaperPosition.status == "open"))),
        D(0),
    )
    assert state.equity == state.cash + marked
    assert state.equity == state.starting_capital + state.realized_pnl + state.unrealized_pnl
    for position in session.scalars(select(PaperPosition)).all():
        trades = session.scalars(select(PaperTrade).where(PaperTrade.position_id == position.id)).all()
        bought = sum((t.quantity for t in trades if t.side == "buy"), D(0))
        sold = sum((t.quantity for t in trades if t.side == "sell"), D(0))
        assert position.quantity == bought - sold
        assert position.initial_quantity == bought
        assert position.fees_usd == sum((t.fee for t in trades), D(0))
    return state


async def test_cycle_opens_one_position_and_reconciles(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        signal = _buy_signal(session, token.id)
        _set_state(session, "running")
        session.commit()

        first = run_cycle(session, t0 + timedelta(seconds=10))
        session.commit()
        assert first["entries"][0]["action"] == "opened"

        # Same signal again, then a "restarted worker" with a fresh session.
        second = run_cycle(session, t0 + timedelta(seconds=20))
        session.commit()
        assert second["entries"][0]["action"] == "already_handled"
    finally:
        session.close()

    restarted = session_factory()()
    try:
        run_cycle(restarted, t0 + timedelta(seconds=30))
        restarted.commit()
        assert restarted.scalar(select(func.count()).select_from(PaperOrder)) == 1
        assert restarted.scalar(select(func.count()).select_from(PaperPosition)) == 1
        assert restarted.scalar(select(func.count()).select_from(PaperTrade)) == 1
        deposits = restarted.scalars(
            select(PaperLedgerEntry).where(PaperLedgerEntry.entry_type == "deposit")
        ).all()
        assert [row.amount for row in deposits] == [D("500")]
        position = restarted.scalar(select(PaperPosition))
        trade = restarted.scalar(select(PaperTrade))
        assert position.signal_id == signal.id
        assert position.cost_basis_usd == trade.notional_usd + trade.fee
        assert trade.notional_usd == (D("500") * D("0.01") / D("0.15")).quantize(D("1e-12"))
        assert position.stop_price == (position.entry_price * D("0.85")).quantize(D("1e-18"))
        state = _assert_books_reconcile(restarted, t0 + timedelta(seconds=30))
        assert state.cash == D("500") - trade.notional_usd - trade.fee
        # Marked at the quote, the position is worth less than it cost: slippage and fees.
        assert state.unrealized_pnl < 0
        assert state.equity < D("500")
        assert restarted.scalar(select(func.count()).select_from(PortfolioSnapshot)) == 3
    finally:
        restarted.close()


async def test_duplicate_entry_is_refused_by_idempotency_key_and_open_position_index(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        signal = _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        again = try_entry(session, signal, PaperConfig(), t0)
        assert again["action"] == "already_handled"
        other_signal = _buy_signal(session, token.id, score=90)
        third = try_entry(session, other_signal, PaperConfig(), t0)
        assert third["action"] == "refused"
        assert "token concentration" in third["reason"]
        session.commit()
        with pytest.raises(IntegrityError):
            session.add(PaperPosition(token_id=token.id, status="open", quantity=D("1")))
            session.flush()
        session.rollback()
        assert session.scalar(select(func.count()).select_from(PaperPosition)) == 1
    finally:
        session.close()


async def test_stale_or_missing_data_blocks_entries(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        stale = _seed_market(session, at=t0 - timedelta(minutes=30))
        shallow = _seed_market(session, mint=MINT_B, liquidity=2000, at=t0, source="pair-2")
        _buy_signal(session, stale.id)
        _buy_signal(session, shallow.id)
        _set_state(session, "running")
        result = run_cycle(session, t0)
        session.commit()
        reasons = " ".join(item["reason"] for item in result["entries"])
        assert "stale market data" in reasons
        assert "below minimum" in reasons
        assert session.scalar(select(func.count()).select_from(PaperOrder)) == 0
        assert session.scalar(select(func.count()).select_from(RiskEvent)) == 2
        _assert_books_reconcile(session, t0)
        assert cash_balance(session) == D("500")
    finally:
        session.close()


async def test_paused_and_stopped_bot_open_nothing(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        for state in ("stopped", "paused"):
            _set_state(session, state)
            result = run_cycle(session, t0)
            assert result["entries"] == []
        session.commit()
        assert session.scalar(select(func.count()).select_from(PaperOrder)) == 0
    finally:
        session.close()


async def test_stop_loss_closes_position_with_correct_realized_pnl(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        session.commit()
        position = session.scalar(select(PaperPosition))
        cost = position.cost_basis_usd
        quantity = position.quantity

        _seed_market(session, price="0.008", at=t0 + timedelta(seconds=60), source="pair-1b")
        result = run_cycle(session, t0 + timedelta(seconds=70))
        session.commit()
        assert result["exits"][0]["action"] == "stop_loss"
        session.refresh(position)
        assert position.status == "closed"
        assert position.exit_reason == "stop_loss"
        assert position.quantity == 0
        assert position.cost_basis_usd == 0
        sell = session.scalar(select(PaperTrade).where(PaperTrade.side == "sell"))
        assert sell.quantity == quantity
        assert sell.realized_pnl_usd == sell.notional_usd - sell.fee - cost
        assert position.realized_pnl_usd == sell.realized_pnl_usd
        # A 20% drop from entry loses roughly the risk budget plus costs, not more.
        assert D("-10") < position.realized_pnl_usd < D("-5")
        state = _assert_books_reconcile(session, t0 + timedelta(seconds=70))
        assert state.unrealized_pnl == 0
        assert state.equity == D("500") + position.realized_pnl_usd
        assert state.fees == sum((t.fee for t in session.scalars(select(PaperTrade))), D(0))
    finally:
        session.close()


async def test_partial_take_profit_then_trailing_stop(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        session.commit()
        position = session.scalar(select(PaperPosition))
        initial = position.quantity

        _seed_market(session, price="0.0135", at=t0 + timedelta(seconds=60), source="p2")
        result = run_cycle(session, t0 + timedelta(seconds=70))
        assert result["exits"][0]["action"] == "partial_take_profit"
        session.refresh(position)
        assert position.status == "open"
        assert position.partial_taken is True
        assert position.quantity == initial - (initial * D("0.5")).quantize(D("1e-12"), rounding="ROUND_DOWN")
        assert position.stop_price == position.entry_price
        assert position.realized_pnl_usd > 0

        # Higher high, then a pullback of more than 20% from it.
        _seed_market(session, price="0.0160", at=t0 + timedelta(seconds=120), source="p3")
        assert run_cycle(session, t0 + timedelta(seconds=130))["exits"][0]["action"] == "hold"
        _seed_market(session, price="0.0125", at=t0 + timedelta(seconds=180), source="p4")
        result = run_cycle(session, t0 + timedelta(seconds=190))
        session.commit()
        assert result["exits"][0]["action"] == "trailing_stop"
        session.refresh(position)
        assert position.status == "closed"
        assert position.exit_reason == "trailing_stop"
        assert position.realized_pnl_usd > 0
        _assert_books_reconcile(session, t0 + timedelta(seconds=190))
    finally:
        session.close()


async def test_stale_data_defers_exit_and_keeps_position(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        result = run_cycle(session, t0 + timedelta(minutes=10))
        session.commit()
        assert result["exits"][0]["action"] == "deferred"
        position = session.scalar(select(PaperPosition))
        assert position.status == "open"
        assert position.stop_price is not None
        kinds = session.scalars(select(RiskEvent.kind)).all()
        assert "exit_deferred" in kinds
    finally:
        session.close()


async def test_daily_loss_limit_blocks_new_entries(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        session.commit()
        # Pretend the day started much richer, so today's PnL breaches 5%.
        session.add(
            PortfolioSnapshot(
                cash=D("600"),
                equity=D("600"),
                captured_at=t0.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(seconds=1),
            )
        )
        other = _seed_market(session, mint=MINT_B, at=t0, source="pair-2")
        _buy_signal(session, other.id)
        result = run_cycle(session, t0 + timedelta(seconds=5))
        session.commit()
        assert result["entries_blocked"] == "daily loss limit"
        assert session.scalar(select(func.count()).select_from(PaperPosition)) == 1
    finally:
        session.close()


async def test_paper_api_reports_ledger_and_validates_settings(client):
    unauthenticated = await client.get("/api/v1/portfolio")
    assert unauthenticated.status_code == 401

    csrf = (await client.get("/api/v1/auth/csrf")).json()["csrf_token"]
    headers = {"X-CSRF-Token": csrf}
    login = await client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert login.status_code == 200

    before = (await client.get("/api/v1/portfolio")).json()
    assert before["status"] == "unavailable"
    assert before["cash"] is None

    bad = await client.put("/api/v1/paper/settings", headers=headers, json={"risk_per_trade_pct": "0.05"})
    assert bad.status_code == 422
    unknown = await client.put("/api/v1/paper/settings", headers=headers, json={"live": True})
    assert unknown.status_code == 422
    secret = await client.put("/api/v1/paper/settings", headers=headers, json={"private_key": "x"})
    assert secret.status_code == 400
    ok = await client.put(
        "/api/v1/paper/settings",
        headers=headers,
        json={"max_open_positions": 3, "stop_loss_pct": "0.10"},
    )
    assert ok.status_code == 200
    assert ok.json()["settings"]["max_open_positions"] == 3

    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        session.commit()
    finally:
        session.close()

    fixed = await client.put("/api/v1/paper/settings", headers=headers, json={"starting_capital_usd": "1000"})
    assert fixed.status_code == 409

    body = (await client.get("/api/v1/portfolio")).json()
    assert body["status"] == "ok"
    assert D(body["equity"]) == D(body["cash"]) + D(body["positions_value"])
    assert body["open_positions"] == 1
    assert body["limits"]["stop_loss_pct"] == "0.10"

    positions = (await client.get("/api/v1/positions")).json()
    assert positions["total"] == 1
    assert positions["items"][0]["mint"] == MINT
    entry = D(positions["items"][0]["entry_price"])
    assert D(positions["items"][0]["stop_price"]) == (entry * D("0.9")).quantize(D("1e-18"))
    assert (await client.get("/api/v1/positions?status=closed")).json()["total"] == 0
    assert (await client.get("/api/v1/positions?status=bogus")).status_code == 422

    trades = (await client.get("/api/v1/trades")).json()
    assert trades["total"] == 1
    assert trades["items"][0]["side"] == "buy"
    assert D(trades["items"][0]["fee_usd"]) > 0

    orders = (await client.get("/api/v1/paper/orders")).json()
    assert orders["items"][0]["status"] == "filled"
    history = (await client.get("/api/v1/portfolio/history")).json()
    assert history["total"] == 1

    status = (await client.get("/api/v1/system/status")).json()
    modules = {item["id"]: item for item in status["modules"]}
    assert modules["paper_execution"]["status"] == "live"
    assert status["execution"]["paper_ledger"] == "active"
    assert status["execution"]["signing"] == "disabled"

    live = await client.post("/api/v1/execution/orders", headers=headers, json={"symbol": "TEST", "side": "buy"})
    assert live.status_code == 403
