"""Section 17 checks for wallet performance, token risk, and signal scoring."""

from datetime import datetime, timedelta, timezone

from app.collectors.store import session_factory, store_market_rows, store_posts, store_wallet_events
from app.intelligence.market import regime_from_observations
from app.intelligence.risk import assess_token
from app.intelligence.run import refresh_wallet_performance, score_stored_tokens
from app.intelligence.signals import score_signal
from app.intelligence.social import extract_calls
from app.intelligence.wallets import performance_from_events
from app.models import PaperOrder, PaperPosition, PaperTrade, TradingSignal
from app.providers.jupiter import SOL_MINT
from sqlalchemy import func, select


def _swap(pnl: str, *, side: str = "sell", notional: str = "100", early: bool = False) -> dict:
    return {
        "attribution_status": "swap",
        "side": side,
        "realized_pnl_usd": pnl,
        "cost_basis_usd": "100",
        "notional_usd": notional,
        "observed_at": datetime(2026, 11, 1, tzinfo=timezone.utc),
        "early_entry": early,
    }


def test_uncertain_events_are_excluded_from_realized_pnl():
    metrics = performance_from_events(
        [
            _swap("10"),
            {"attribution_status": "uncertain", "side": "sell", "realized_pnl_usd": "1000000"},
            {"attribution_status": "swap", "side": "buy", "realized_pnl_usd": None},
        ]
    )
    assert metrics["realized_pnl_usd"] == 10
    assert metrics["reliable"] is False
    assert metrics["classification"] == "Newly discovered wallet"
    assert metrics["excluded_uncertain_events"] == 2
    assert metrics["unrealized_pnl_usd"] is None


def test_reliable_sample_classifies_from_closed_swaps_only():
    events = [_swap("12") for _ in range(5)]
    events.append(_swap("-4"))
    events.append({"attribution_status": "uncertain", "side": "sell", "realized_pnl_usd": "-500"})
    metrics = performance_from_events(events)
    assert metrics["reliable"] is True
    assert metrics["reliable_sample_size"] == 6
    assert metrics["realized_pnl_usd"] == 56
    assert metrics["classification"] == "High-performing wallet"
    assert metrics["win_rate_interval"] is not None
    assert "insider" not in metrics["classification"].lower()


def test_whale_and_cluster_labels_stay_neutral():
    whale = performance_from_events([_swap("1", notional="150000") for _ in range(5)])
    cluster = performance_from_events(
        [{"attribution_status": "uncertain", "side": "buy"}],
        in_cluster=True,
    )
    assert whale["classification"] == "Whale"
    assert cluster["classification"] == "Suspicious wallet cluster"


def test_token_risk_separates_facts_from_unknowns_and_never_claims_safe():
    known = assess_token(
        {
            "mint_authority_active": True,
            "freeze_authority_active": False,
            "liquidity_usd": 1000,
            "holder_top10_pct": None,
            "price_change_24h": 120,
        }
    )
    assert "mint authority is active" in known["confirmed_facts"]
    assert "low liquidity" in known["risk_indicators"]
    assert "holder concentration" in known["unknown"]
    assert known["extreme_expansion"] is True
    assert known["safe_claim"] is False
    assert known["safety_score"] <= 85
    unknown = assess_token({})
    assert unknown["data_quality"] == "insufficient"
    assert unknown["safe_claim"] is False
    assert unknown["safety_score"] <= 85


def test_signal_score_is_reproducible_and_drops_missing_factors():
    factors = {
            "smart_wallet": {"score": 80, "note": "five closed swaps"},
            "social": {"score": None, "note": "unavailable — needs X_BEARER_TOKEN"},
            "onchain_momentum": {"score": 80, "note": "stored 24h change"},
            "token_safety": {"score": 80, "note": "authorities revoked"},
            "market": {"score": 80, "note": "neutral"},
    }
    first = score_signal(factors, market_recommendation="TRADEABLE", extreme_expansion=False)
    second = score_signal(factors, market_recommendation="TRADEABLE", extreme_expansion=False)
    assert first == second
    assert "social" in first["missing_factors"]
    used = [item for item in first["factors"] if item["used"]]
    weight = sum(item["weight"] for item in used)
    expected = round(sum(item["score"] * item["weight"] for item in used) / weight, 2)
    assert first["score"] == expected
    assert first["confidence"] == round(weight, 4)
    assert first["action"] == "BUY"


def test_signal_rules_block_buy_without_enough_evidence():
    strong = {
        "smart_wallet": {"score": 90},
        "social": {"score": 90},
        "onchain_momentum": {"score": 90},
        "token_safety": {"score": 90},
        "market": {"score": 90},
    }
    blocked = score_signal(strong, market_recommendation="NO TRADE", extreme_expansion=False)
    expanded = score_signal(strong, market_recommendation="TRADEABLE", extreme_expansion=True)
    one = score_signal(
        {"token_safety": {"score": 99}},
        market_recommendation="TRADEABLE",
        extreme_expansion=False,
    )
    unsafe = score_signal(
        {
            "smart_wallet": {"score": 90},
            "onchain_momentum": {"score": 90},
            "token_safety": {"score": 20},
            "market": {"score": 90},
        },
        market_recommendation="TRADEABLE",
        extreme_expansion=False,
    )
    assert blocked["action"] == "WAIT"
    assert expanded["action"] == "WAIT"
    assert one["action"] == "WAIT"
    assert unsafe["action"] == "AVOID"
    assert score_signal({}, market_recommendation="TRADEABLE", extreme_expansion=False)["action"] == "WAIT"


def test_ticker_only_text_does_not_become_a_call():
    assert extract_calls("$BONK is sending it") == []
    mint = "So11111111111111111111111111111111111111112"
    calls = extract_calls(f"watching {mint}", known_mints={mint})
    assert calls == [{"mint": mint, "ticker": None, "evidence": "contract address mention"}]


def test_market_regime_says_no_trade_when_sol_history_is_missing():
    regime = regime_from_observations([], median_liquidity_usd=None, new_token_count=0)
    assert regime["recommendation"] == "NO TRADE"
    weak = regime_from_observations([100, 90], median_liquidity_usd=50_000, new_token_count=2)
    thin = regime_from_observations(
        [100, 101], median_liquidity_usd=50_000, new_token_count=20, tradeable_token_count=2
    )
    assert thin["recommendation"] == "NO TRADE"
    assert thin["regime"] == "low-liquidity"
    # Tiny fresh pools are excluded: three deep pools are enough to trade.
    deep = regime_from_observations(
        [100, 101], median_liquidity_usd=80_000, new_token_count=20, tradeable_token_count=3
    )
    assert deep["recommendation"] == "TRADEABLE"
    assert weak["recommendation"] == "NO TRADE"


async def test_scoring_persists_explainable_signals_and_does_not_open_paper_trades(client):
    now = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        store_market_rows(
            session,
            [
                {
                    "provider": "jupiter",
                    "source_id": "sol-a",
                    "mint": SOL_MINT,
                    "symbol": "SOL",
                    "price_usd": "100",
                    "quality": "live",
                    "observed_at": now - timedelta(hours=2),
                    "retrieved_at": now - timedelta(hours=2),
                },
                {
                    "provider": "jupiter",
                    "source_id": "sol-b",
                    "mint": SOL_MINT,
                    "symbol": "SOL",
                    "price_usd": "101",
                    "quality": "live",
                    "observed_at": now,
                    "retrieved_at": now,
                },
                {
                    "provider": "dexscreener",
                    "source_id": "pair-1",
                    "mint": "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
                    "symbol": "TEST",
                    "price_usd": "0.01",
                    "liquidity_usd": 40000,
                    "price_change_24h": 5,
                    "quality": "live",
                    "observed_at": now,
                    "retrieved_at": now,
                },
            ],
        )
        store_wallet_events(
            session,
            [
                {
                    "provider": "test",
                    "address": "11111111111111111111111111111111",
                    "signature": f"sig-{index}",
                    "observed_at": now,
                    "retrieved_at": now,
                    "quality": "delayed",
                    "attribution_status": "swap",
                    "side": "sell",
                    "mint": "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
                    "realized_pnl_usd": "8",
                    "cost_basis_usd": "100",
                    "notional_usd": "100",
                }
                for index in range(5)
            ],
        )
        store_posts(
            session,
            [
                {
                    "provider": "x",
                    "external_id": "1",
                    "author_id": "100",
                    "text": "$BONK only",
                    "published_at": now,
                    "retrieved_at": now,
                    "quality": "live",
                }
            ],
        )
        refresh_wallet_performance(session)
        result = score_stored_tokens(session)
        session.commit()
        signal = session.scalar(select(TradingSignal).order_by(TradingSignal.created_at.desc()))
        paper = session.scalar(select(func.count()).select_from(PaperOrder))
        positions = session.scalar(select(func.count()).select_from(PaperPosition))
        trades = session.scalar(select(func.count()).select_from(PaperTrade))
    finally:
        session.close()
    assert result["signals"] >= 1
    assert signal is not None
    assert signal.scores["missing_factors"]
    assert any(item["factor"] == "social" and item["used"] is False for item in signal.scores["factors"])
    assert paper == 0
    assert positions == 0
    assert trades == 0
