"""Autonomous paper-trading cycle.

One cycle, run by the worker every minute:

1. Take a Postgres transaction-level advisory lock. A second worker or a
   duplicate task skips instead of trading twice.
2. Write the starting deposit if the ledger is empty (only once, ever).
3. Mark every open position from the latest stored observation and run its
   exits (stop loss, partial take profit, take profit, trailing stop, safety,
   maximum holding time). Stale or missing data defers the exit; the position
   and its levels are kept.
4. When the bot is `running`, open positions from fresh `BUY` signals that
   pass the risk limits. Each signal can create at most one entry order
   (unique idempotency key) and each token at most one open position (unique
   partial index).
5. Store a portfolio snapshot.

Bot states: `running` trades entries and exits. `paused` keeps managing exits
but opens nothing. `stopped` only marks positions and records snapshots.

There is no signer and no chain submission here. Fills come from
`app.paper.simulator`.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import ROUND_DOWN, Decimal

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.logging_setup import get_logger
from app.models import (
    PaperOrder,
    PaperPosition,
    RiskEvent,
    StrategyVersion,
    TradingSignal,
    TradingStrategy,
    UserSetting,
)
from app.paper.config import SETTINGS_KEY, PaperConfig, load_config
from app.paper.exits import ExitDecision, evaluate_exit, levels_for_entry
from app.paper.ledger import (
    apply_buy,
    apply_sell,
    ensure_initial_deposit,
    latest_quote,
    open_positions,
    portfolio,
    record_snapshot,
)
from app.paper.risk import daily_loss_breached, size_entry
from app.paper.simulator import QUANT, quote_problem, simulate_buy, simulate_sell

log = get_logger("atlas.paper")

# Arbitrary constant for pg_try_advisory_xact_lock. Shared by every worker.
CYCLE_LOCK_ID = 4_120_004
RISK_EVENT_COOLDOWN = timedelta(hours=1)


def bot_state(session: Session) -> str:
    row = session.scalar(select(UserSetting).where(UserSetting.key == "bot_control"))
    if row is None or not isinstance(row.value, dict):
        return "stopped"
    state = row.value.get("state", "stopped")
    return state if state in {"stopped", "running", "paused"} else "stopped"


def current_config(session: Session) -> PaperConfig:
    row = session.scalar(select(UserSetting).where(UserSetting.key == SETTINGS_KEY))
    return load_config(row.value if row is not None and isinstance(row.value, dict) else None)


def _risk_event(
    session: Session,
    *,
    kind: str,
    reason: str,
    now: datetime,
    token_id: int | None = None,
    signal_id: int | None = None,
    detail: dict | None = None,
    dedupe: bool = False,
) -> None:
    if dedupe:
        recent = session.scalar(
            select(RiskEvent.id).where(
                RiskEvent.kind == kind,
                RiskEvent.token_id.is_(None) if token_id is None else RiskEvent.token_id == token_id,
                RiskEvent.reason == reason,
                RiskEvent.created_at >= now - RISK_EVENT_COOLDOWN,
            )
        )
        if recent is not None:
            return
    session.add(
        RiskEvent(
            kind=kind,
            reason=reason[:500],
            token_id=token_id,
            signal_id=signal_id,
            detail=detail or {},
            created_at=now,
        )
    )


def _safety_failed(session: Session, token_id: int) -> bool:
    latest = session.scalar(
        select(TradingSignal)
        .where(TradingSignal.token_id == token_id)
        .order_by(TradingSignal.created_at.desc())
        .limit(1)
    )
    if latest is None:
        return False
    risk = (latest.scores or {}).get("risk_score")
    try:
        return risk is not None and float(risk) > 60
    except (TypeError, ValueError):
        return False


def _new_order(session: Session, **values) -> PaperOrder | None:
    """Insert an order inside a savepoint. Returns None if the key already exists."""
    order = PaperOrder(**values)
    try:
        with session.begin_nested():
            session.add(order)
            session.flush()
    except IntegrityError:
        return None
    return order


def manage_position(session: Session, position: PaperPosition, config: PaperConfig, now: datetime) -> dict:
    quote = latest_quote(session, position.token_id, now)
    problem = quote_problem(quote, config)
    if quote.price_usd is not None and problem is None:
        position.last_price = quote.price_usd
        position.last_marked_at = now
        if position.high_water_price is None or quote.price_usd > position.high_water_price:
            position.high_water_price = quote.price_usd
    if problem:
        _risk_event(
            session,
            kind="exit_deferred",
            reason=f"cannot evaluate exits: {problem}",
            token_id=position.token_id,
            detail={"position_id": position.id},
            now=now,
            dedupe=True,
        )
        return {"position_id": position.id, "action": "deferred", "reason": problem}

    decision = evaluate_exit(
        price=quote.price_usd,
        stop_price=position.stop_price,
        partial_take_profit_price=position.partial_take_profit_price,
        take_profit_price=position.take_profit_price,
        trailing_pct=position.trailing_stop_pct,
        high_water=position.high_water_price,
        partial_taken=position.partial_taken,
        partial_fraction=config.partial_take_profit_fraction,
        opened_at=position.opened_at,
        now=now,
        max_holding_hours=config.max_holding_hours,
        safety_failed=_safety_failed(session, position.token_id),
    )
    if decision is None:
        return {"position_id": position.id, "action": "hold"}

    return execute_exit(session, position, quote, decision, config, now)


def execute_exit(
    session: Session,
    position: PaperPosition,
    quote,
    decision: ExitDecision,
    config: PaperConfig,
    now: datetime,
) -> dict:
    quantity = position.quantity
    if decision.fraction < 1:
        quantity = (position.quantity * decision.fraction).quantize(QUANT, rounding=ROUND_DOWN)
    sequence = session.scalar(
        select(func.count()).select_from(PaperOrder).where(
            PaperOrder.position_id == position.id, PaperOrder.side == "sell"
        )
    )
    fill = simulate_sell(quantity, quote, config)
    order = _new_order(
        session,
        token_id=position.token_id,
        signal_id=None,
        position_id=position.id,
        side="sell",
        status=fill.status,
        reason=decision.reason,
        idempotency_key=f"exit:{position.id}:{decision.reason}:{int(sequence or 0)}",
        quantity=quantity,
        requested_notional_usd=None,
        quote_price=quote.price_usd,
        quote_age_seconds=quote.age_seconds,
        failure_reason=fill.reason if not fill.ok else None,
        detail={"price_impact_pct": str(fill.price_impact_pct), "note": fill.reason},
        created_at=now,
        updated_at=now,
    )
    if order is None:
        return {"position_id": position.id, "action": "duplicate_exit_skipped"}
    if not fill.ok:
        _risk_event(
            session,
            kind="exit_failed",
            reason=f"{decision.reason} sell rejected: {fill.reason}",
            token_id=position.token_id,
            detail={"position_id": position.id, "order_id": order.id},
            now=now,
        )
        return {"position_id": position.id, "action": "exit_rejected", "reason": fill.reason}

    apply_sell(session, order=order, position=position, fill=fill, now=now)
    if decision.reason == "partial_take_profit":
        position.partial_taken = True
        # Lock in breakeven on the remainder once profit has been taken.
        if position.entry_price is not None and (
            position.stop_price is None or position.stop_price < position.entry_price
        ):
            position.stop_price = position.entry_price
    if position.quantity <= 0:
        position.status = "closed"
        position.closed_at = now
        position.exit_reason = decision.reason
        position.quantity = Decimal(0)
    log.info(
        "paper_exit",
        position_id=position.id,
        reason=decision.reason,
        status=fill.status,
        quantity=str(fill.quantity),
        price=str(fill.price),
    )
    return {
        "position_id": position.id,
        "action": decision.reason,
        "status": fill.status,
        "closed": position.status == "closed",
    }


def _disabled_versions(session: Session) -> set[int]:
    """Strategy versions whose strategy is disabled. Their BUY signals are not traded."""
    rows = session.execute(
        select(StrategyVersion.id)
        .join(TradingStrategy, TradingStrategy.id == StrategyVersion.strategy_id)
        .where(TradingStrategy.enabled.is_(False))
    ).all()
    return {row[0] for row in rows}


def _entry_candidates(session: Session, config: PaperConfig, now: datetime) -> list[TradingSignal]:
    since = now - timedelta(seconds=config.signal_max_age_seconds)
    rows = session.scalars(
        select(TradingSignal)
        .where(TradingSignal.created_at >= since)
        .order_by(TradingSignal.created_at.desc(), TradingSignal.id.desc())
    ).all()
    latest: dict[int, TradingSignal] = {}
    for row in rows:
        latest.setdefault(row.token_id, row)
    disabled = _disabled_versions(session)
    buys = [
        row
        for row in latest.values()
        if row.action == "BUY" and (row.strategy_version_id is None or row.strategy_version_id not in disabled)
    ]

    def score(row: TradingSignal) -> float:
        try:
            return float((row.scores or {}).get("score") or 0)
        except (TypeError, ValueError):
            return 0.0

    return sorted(buys, key=lambda row: (-score(row), row.id))


def try_entry(session: Session, signal: TradingSignal, config: PaperConfig, now: datetime) -> dict:
    key = f"entry:signal:{signal.id}"
    if session.scalar(select(PaperOrder.id).where(PaperOrder.idempotency_key == key)) is not None:
        return {"signal_id": signal.id, "action": "already_handled"}

    state = portfolio(session, now)
    sizing = size_entry(state.book(), signal.token_id, config)
    quote = latest_quote(session, signal.token_id, now)
    problem = quote_problem(quote, config)
    if problem is None and quote.liquidity_usd is not None and quote.liquidity_usd < config.min_liquidity_usd:
        problem = f"liquidity {quote.liquidity_usd:.0f} USD below minimum {config.min_liquidity_usd}"
    if not sizing.allowed or problem:
        reasons = list(sizing.reasons)
        if problem:
            reasons.append(problem)
        reason = "; ".join(reasons)
        _risk_event(
            session,
            kind="entry_refused",
            reason=reason,
            token_id=signal.token_id,
            signal_id=signal.id,
            detail={"limits": sizing.limits},
            now=now,
            dedupe=True,
        )
        # Refusals for a fresh signal are retried next cycle (limits can free
        # up). No order row is written, so nothing is "used up".
        return {"signal_id": signal.id, "action": "refused", "reason": reason}

    fill = simulate_buy(sizing.notional_usd, quote, config)
    order = _new_order(
        session,
        token_id=signal.token_id,
        strategy_version_id=signal.strategy_version_id,
        signal_id=signal.id,
        side="buy",
        status=fill.status,
        reason="entry",
        idempotency_key=key,
        quantity=fill.quantity,
        requested_notional_usd=sizing.notional_usd,
        quote_price=quote.price_usd,
        quote_age_seconds=quote.age_seconds,
        failure_reason=fill.reason if not fill.ok else None,
        detail={"limits": sizing.limits, "price_impact_pct": str(fill.price_impact_pct), "note": fill.reason},
        created_at=now,
        updated_at=now,
    )
    if order is None:
        return {"signal_id": signal.id, "action": "already_handled"}
    if not fill.ok:
        _risk_event(
            session,
            kind="entry_failed",
            reason=f"simulated fill rejected: {fill.reason}",
            token_id=signal.token_id,
            signal_id=signal.id,
            detail={"order_id": order.id},
            now=now,
        )
        return {"signal_id": signal.id, "action": "rejected", "reason": fill.reason}

    position = PaperPosition(
        token_id=signal.token_id,
        signal_id=signal.id,
        status="open",
        quantity=Decimal(0),
        initial_quantity=Decimal(0),
        cost_basis_usd=Decimal(0),
        realized_pnl_usd=Decimal(0),
        fees_usd=Decimal(0),
        slippage_usd=Decimal(0),
        opened_at=now,
        created_at=now,
        updated_at=now,
    )
    try:
        with session.begin_nested():
            session.add(position)
            session.flush()
    except IntegrityError:
        # Another open position for the token exists. Keep the order as a record.
        order.status = "rejected"
        order.failure_reason = "an open position for this token already exists"
        order.filled_quantity = Decimal(0)
        return {"signal_id": signal.id, "action": "duplicate_position_refused"}

    order.position_id = position.id
    apply_buy(session, order=order, position=position, fill=fill, now=now)
    levels = levels_for_entry(position.entry_price, config)
    position.stop_price = levels.stop_price
    position.partial_take_profit_price = levels.partial_take_profit_price
    position.take_profit_price = levels.take_profit_price
    position.trailing_stop_pct = levels.trailing_stop_pct
    position.high_water_price = quote.price_usd
    position.last_price = quote.price_usd
    position.last_marked_at = now
    log.info(
        "paper_entry",
        signal_id=signal.id,
        position_id=position.id,
        status=fill.status,
        notional=str(fill.notional_usd),
        price=str(fill.price),
    )
    return {
        "signal_id": signal.id,
        "action": "opened",
        "status": fill.status,
        "position_id": position.id,
        "notional_usd": str(fill.notional_usd),
    }


def close_position(session: Session, position_id: int, now: datetime | None = None) -> dict:
    """Close an open paper position at the simulated sell price. Used by the dashboard."""
    now = now or datetime.now(timezone.utc)
    session.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": CYCLE_LOCK_ID})
    position = session.scalar(select(PaperPosition).where(PaperPosition.id == position_id).with_for_update())
    if position is None:
        return {"action": "not_found"}
    if position.status != "open":
        return {"position_id": position.id, "action": "already_closed"}
    config = current_config(session)
    quote = latest_quote(session, position.token_id, now)
    problem = quote_problem(quote, config)
    if problem:
        return {"position_id": position.id, "action": "deferred", "reason": problem}
    position.last_price = quote.price_usd
    position.last_marked_at = now
    return execute_exit(session, position, quote, ExitDecision("manual", Decimal(1)), config, now)


def run_cycle(session: Session, now: datetime | None = None) -> dict:
    """Run one paper cycle inside the caller's transaction. The caller commits."""
    now = now or datetime.now(timezone.utc)
    locked = session.execute(text("SELECT pg_try_advisory_xact_lock(:id)"), {"id": CYCLE_LOCK_ID}).scalar()
    if not locked:
        return {"skipped": "another paper cycle holds the lock"}

    config = current_config(session)
    ensure_initial_deposit(session, config)
    state = bot_state(session)
    result: dict = {"state": state, "exits": [], "entries": []}

    for position in open_positions(session):
        if state == "stopped":
            quote = latest_quote(session, position.token_id, now)
            if quote.price_usd is not None and quote_problem(quote, config) is None:
                position.last_price = quote.price_usd
                position.last_marked_at = now
            continue
        result["exits"].append(manage_position(session, position, config, now))
    session.flush()

    if state == "running":
        book = portfolio(session, now).book()
        if daily_loss_breached(book, config):
            _risk_event(
                session,
                kind="daily_loss_limit",
                reason="daily loss limit reached; new entries disabled until the next UTC day",
                now=now,
                detail={"daily_pnl": str(book.daily_pnl), "day_start_equity": str(book.day_start_equity)},
                dedupe=True,
            )
            result["entries_blocked"] = "daily loss limit"
        else:
            for signal in _entry_candidates(session, config, now):
                result["entries"].append(try_entry(session, signal, config, now))
                session.flush()

    snap = record_snapshot(session, now)
    result["equity"] = str(snap.equity)
    result["cash"] = str(snap.cash)
    return result
