"""Phase 5 dashboard controls: every control changes backend state."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import func, select

from app.collectors.jobs import _watched, _x_query
from app.collectors.store import session_factory
from app.models import PaperPosition, PaperTrade, StrategyVersion, TradingStrategy
from app.paper.analytics import max_drawdown, performance
from app.paper.engine import run_cycle
from tests.test_paper import MINT, _buy_signal, _seed_market, _set_state

D = Decimal
WALLET = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr"


async def _login(client) -> dict:
    csrf = (await client.get("/api/v1/auth/csrf")).json()["csrf_token"]
    headers = {"X-CSRF-Token": csrf}
    response = await client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert response.status_code == 200
    return headers


def _open_position() -> int:
    session = session_factory()()
    try:
        token = _seed_market(session, at=datetime.now(timezone.utc))
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session)
        session.commit()
        return session.scalar(select(PaperPosition.id))
    finally:
        session.close()


def test_analytics_statistics():
    stats = performance(
        [
            {"realized_pnl": D("10"), "strategy": "a", "exit_reason": "take_profit"},
            {"realized_pnl": D("-4"), "strategy": "a", "exit_reason": "stop_loss"},
            {"realized_pnl": D("6"), "strategy": "b", "exit_reason": "trailing_stop"},
        ],
        [D("500"), D("520"), D("494"), D("512")],
        D("500"),
    )
    overall = stats["overall"]
    assert overall["closed_trades"] == 3
    assert D(overall["win_rate"]) == D(2) / D(3)
    assert D(overall["roi"]) == D("12") / D("500")
    assert D(overall["profit_factor"]) == D("16") / D("4")
    assert D(overall["average_win"]) == D("8")
    assert D(overall["average_loss"]) == D("-4")
    assert D(overall["max_drawdown_pct"]) == D("26") / D("520")
    assert [row["strategy"] for row in stats["strategies"]] == ["a", "b"]
    assert stats["exit_reasons"] == {"stop_loss": 1, "take_profit": 1, "trailing_stop": 1}
    assert max_drawdown([]) is None
    empty = performance([], [], D("500"))["overall"]
    assert empty["win_rate"] is None and empty["profit_factor"] is None


async def test_close_position_from_dashboard(client):
    headers = await _login(client)
    position_id = _open_position()

    closed = await client.post(f"/api/v1/paper/positions/{position_id}/close", headers=headers)
    assert closed.status_code == 200
    assert closed.json()["action"] == "manual"
    assert closed.json()["closed"] is True

    again = await client.post(f"/api/v1/paper/positions/{position_id}/close", headers=headers)
    assert again.json()["action"] == "already_closed"
    missing = await client.post("/api/v1/paper/positions/999999/close", headers=headers)
    assert missing.status_code == 404
    no_csrf = await client.post(f"/api/v1/paper/positions/{position_id}/close")
    assert no_csrf.status_code == 403

    session = session_factory()()
    try:
        position = session.get(PaperPosition, position_id)
        assert position.status == "closed"
        assert position.exit_reason == "manual"
        assert session.scalar(select(func.count()).select_from(PaperTrade)) == 2
    finally:
        session.close()

    analytics = (await client.get("/api/v1/analytics/paper")).json()
    assert analytics["status"] == "ok"
    assert analytics["overall"]["closed_trades"] == 1
    assert analytics["exit_reasons"] == {"manual": 1}
    positions = (await client.get("/api/v1/positions?status=closed")).json()
    assert positions["items"][0]["exit_reason"] == "manual"


async def test_disabled_strategy_is_not_traded_until_enabled(client):
    headers = await _login(client)
    session = session_factory()()
    try:
        strategy = TradingStrategy(name="multi-signal", enabled=False)
        session.add(strategy)
        session.flush()
        version = StrategyVersion(strategy_id=strategy.id, version=1, config={}, approved=False)
        session.add(version)
        token = _seed_market(session, at=datetime.now(timezone.utc))
        signal = _buy_signal(session, token.id)
        signal.strategy_version_id = version.id
        _set_state(session, "running")
        result = run_cycle(session)
        session.commit()
        assert result["entries"] == []
        strategy_id = strategy.id
    finally:
        session.close()

    detail = (await client.get(f"/api/v1/strategies/{strategy_id}")).json()
    assert detail["enabled"] is False
    assert detail["versions"][0]["version"] == 1
    assert "unavailable" in detail["backtesting"]
    toggled = await client.patch(f"/api/v1/strategies/{strategy_id}", headers=headers, json={"enabled": True})
    assert toggled.status_code == 200
    assert toggled.json()["enabled"] is True

    session = session_factory()()
    try:
        result = run_cycle(session)
        session.commit()
        assert result["entries"][0]["action"] == "opened"
    finally:
        session.close()


async def test_wallet_watchlist_is_validated_and_used_by_the_collector(client):
    headers = await _login(client)
    bad = await client.put("/api/v1/settings/watchlist", headers=headers, json={"wallets": ["not-a-wallet"]})
    assert bad.status_code == 422
    ok = await client.put(
        "/api/v1/settings/watchlist", headers=headers, json={"wallets": [WALLET, WALLET, f" {MINT} "]}
    )
    assert ok.status_code == 200
    assert ok.json()["wallets"] == [WALLET, MINT]
    assert (await client.get("/api/v1/settings/watchlist")).json()["wallets"] == [WALLET, MINT]
    session = session_factory()()
    try:
        assert _watched(session) == [WALLET, MINT]
    finally:
        session.close()


async def test_monitored_x_accounts_drive_the_search_query(client):
    headers = await _login(client)
    bad = await client.post("/api/v1/social/accounts", headers=headers, json={"handle": "has space"})
    assert bad.status_code == 422
    added = await client.post("/api/v1/social/accounts", headers=headers, json={"handle": "@atlas_test"})
    assert added.status_code == 200
    assert added.json()["handle"] == "atlas_test"
    assert added.json()["monitored"] is True
    session = session_factory()()
    try:
        assert _x_query(session, "solana") == "from:atlas_test"
    finally:
        session.close()
    off = await client.patch(
        f"/api/v1/social/accounts/{added.json()['id']}", headers=headers, json={"enabled": False}
    )
    assert off.json()["enabled"] is False
    session = session_factory()()
    try:
        assert _x_query(session, "solana") == "solana"
    finally:
        session.close()
    listing = (await client.get("/api/v1/social/accounts")).json()
    assert listing["items"][0]["handle"] == "atlas_test"


async def test_token_scanner_rows_include_market_fields_and_signal(client):
    await _login(client)
    session = session_factory()()
    try:
        token = _seed_market(session, at=datetime.now(timezone.utc) - timedelta(seconds=5))
        _buy_signal(session, token.id, score=81)
        session.commit()
    finally:
        session.close()
    rows = (await client.get("/api/v1/tokens")).json()["items"]
    assert rows[0]["mint"] == MINT
    assert rows[0]["price_change_24h"] == 5
    assert rows[0]["signal"]["action"] == "BUY"
    assert rows[0]["signal"]["score"] == 81
    assert rows[0]["signal"]["safety_score"] == 70


async def test_cors_preflight_allows_dashboard_write_methods(client):
    for method in ("PUT", "PATCH", "POST"):
        response = await client.options(
            "/api/v1/paper/settings",
            headers={
                "Origin": "http://127.0.0.1:43123",
                "Access-Control-Request-Method": method,
                "Access-Control-Request-Headers": "content-type,x-csrf-token",
            },
        )
        assert response.status_code == 200, method
        assert method in response.headers["access-control-allow-methods"]
