import os
import re
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import text

from app.config import Settings, get_settings
from app.execution import gateway
from app.main import app
from app.providers.base import ProviderUnavailable
from app.providers.registry import ADAPTERS
from app.safety import LiveTradingDisabled, SecretMaterialRefused, assert_safe_environment
from app.workers.tasks import write_heartbeat

ROOT = Path(__file__).resolve().parents[2]
IMPORT_FORBIDDEN = re.compile(
    r"^\s*(import|from)\s+(solders|solana|nacl|base58)\b",
    re.MULTILINE,
)
CALL_FORBIDDEN = re.compile(r"send_raw_transaction|sendTransaction")


def test_execution_mode_cannot_be_live(monkeypatch):
    monkeypatch.setenv("DASHBOARD_USERNAME", "atlas")
    monkeypatch.setenv("DASHBOARD_PASSWORD", "atlas-local-dev")
    monkeypatch.setenv("SESSION_SECRET", "dev-session-secret-change")
    monkeypatch.setenv("EXECUTION_MODE", "live")
    with pytest.raises(ValidationError):
        Settings()


def test_production_rejects_local_defaults(monkeypatch):
    monkeypatch.setenv("ATLAS_ENV", "production")
    monkeypatch.setenv("DASHBOARD_USERNAME", "atlas")
    monkeypatch.setenv("DASHBOARD_PASSWORD", "atlas-local-dev")
    monkeypatch.setenv("SESSION_SECRET", "dev-session-secret-change")
    monkeypatch.setenv("EXECUTION_MODE", "paper")
    with pytest.raises(ValidationError):
        Settings()


def test_environment_refuses_private_key(monkeypatch):
    monkeypatch.setenv("SOLANA_PRIVATE_KEY", "not-read")
    with pytest.raises(SecretMaterialRefused):
        assert_safe_environment()
    monkeypatch.delenv("SOLANA_PRIVATE_KEY")
    assert_safe_environment()


def test_source_has_no_signing_path():
    roots = [ROOT / "backend" / "app", ROOT / "frontend"]
    for folder in roots:
        for path in folder.rglob("*"):
            if path.suffix not in {".py", ".ts", ".tsx"}:
                continue
            if "node_modules" in path.parts or ".next" in path.parts:
                continue
            text_value = path.read_text(encoding="utf-8")
            assert IMPORT_FORBIDDEN.search(text_value) is None, path
            assert CALL_FORBIDDEN.search(text_value) is None, path


def test_gateway_refuses_orders():
    with pytest.raises(LiveTradingDisabled):
        gateway.submit_order(symbol="TEST", side="buy")
    status = gateway.status()
    assert status["mode"] == "paper"
    assert status["live_submission"] == "disabled"
    assert status["signing"] == "disabled"
    assert status["paper_ledger"] == "active"


@pytest.mark.asyncio
async def test_keyed_providers_need_credentials():
    for provider_id in ("helius", "birdeye", "x"):
        adapter = ADAPTERS[provider_id]
        blocked = adapter.blocked()
        assert blocked is not None
        assert blocked["detail"] == "unavailable — needs credentials"
        with pytest.raises(ProviderUnavailable):
            await adapter.fetch({})
    assert set(ADAPTERS) == SPEC_PROVIDERS


def test_worker_heartbeat_writes_redis():
    stamp = write_heartbeat()
    assert stamp
    import redis

    client = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
    assert client.get("atlas:worker:heartbeat") == stamp


async def test_health_reports_database_and_redis(client):
    response = await client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["execution_mode"] == "paper"
    assert body["paper_only"] is True
    assert body["live_trading_enabled"] is False
    assert body["phase"] == 6
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["redis"]["status"] == "ok"
    assert body["checks"]["worker"]["status"] == "ok"


SPEC_TABLES = {
    "wallets",
    "wallet_transactions",
    "wallet_performance",
    "wallet_clusters",
    "tracked_social_accounts",
    "social_posts",
    "social_calls",
    "social_performance",
    "tokens",
    "token_snapshots",
    "liquidity_snapshots",
    "market_events",
    "trading_signals",
    "signal_evidence",
    "trading_strategies",
    "strategy_versions",
    "paper_orders",
    "paper_positions",
    "paper_trades",
    "portfolio_snapshots",
    "risk_events",
    "provider_status",
    "system_logs",
    "user_settings",
}

SPEC_MODULES = {
    "data_collection",
    "smart_wallet_intelligence",
    "social_intelligence",
    "token_discovery",
    "onchain_analytics",
    "ai_decision",
    "risk_management",
    "paper_execution",
    "portfolio_analytics",
    "web_dashboard",
    "monitoring",
}

SPEC_PROVIDERS = {"solana_rpc", "helius", "birdeye", "dexscreener", "jupiter", "x"}


async def csrf_headers(client) -> dict[str, str]:
    response = await client.get("/api/v1/auth/csrf")
    assert response.status_code == 200
    return {"X-CSRF-Token": response.json()["csrf_token"]}


async def test_auth_and_api_skeleton(client):
    denied = await client.get("/api/v1/system/status")
    assert denied.status_code == 401

    missing_csrf = await client.post(
        "/api/v1/auth/login",
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert missing_csrf.status_code == 403

    headers = await csrf_headers(client)
    bad = await client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"username": "atlas", "password": "wrong-password"},
    )
    assert bad.status_code == 401

    secret = await client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={
            "username": "atlas",
            "password": "atlas-local-dev",
            "private_key": "never",
        },
    )
    assert secret.status_code == 400

    ok = await client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert ok.status_code == 200
    assert ok.json()["authenticated"] is True
    assert "atlas_session" in ok.cookies

    status = await client.get("/api/v1/system/status")
    assert status.status_code == 200
    payload = status.json()
    assert payload["username"] == "atlas"
    assert payload["health"]["checks"]["database"]["status"] == "ok"
    assert payload["execution"]["signing"] == "disabled"
    assert payload["execution"]["mode"] == "paper"
    assert {item["id"] for item in payload["modules"]} == SPEC_MODULES
    assert all(item["status"] == "unavailable" for item in payload["modules"])
    by_provider = {item["id"]: item for item in payload["providers"]}
    assert set(by_provider) == SPEC_PROVIDERS
    assert "needs credentials" in by_provider["helius"]["detail"]
    assert "needs credentials" in by_provider["birdeye"]["detail"]
    assert "needs credentials" in by_provider["x"]["detail"]
    assert by_provider["dexscreener"]["status"] == "unavailable"
    assert payload["bot"]["engines"] == "marking only; no paper orders"
    assert payload["retention"]["status"] == "unavailable"

    tokens = await client.get("/api/v1/tokens")
    assert tokens.status_code == 200
    assert tokens.json()["items"] == []
    assert tokens.json()["total"] == 0
    assert tokens.json()["status"] == "unavailable"

    portfolio = await client.get("/api/v1/portfolio")
    assert portfolio.json()["cash"] is None
    assert portfolio.json()["equity"] is None

    missing = await client.get("/api/v1/tokens/So11111111111111111111111111111111111111112")
    assert missing.status_code == 404

    created = await client.post(
        "/api/v1/strategies",
        headers=headers,
        json={"name": "multi-signal"},
    )
    assert created.status_code == 501

    fetch = await client.post("/api/v1/providers/helius/fetch", headers=headers)
    assert fetch.status_code == 503
    assert "needs credentials" in fetch.json()["detail"]

    order = await client.post(
        "/api/v1/execution/orders",
        headers=headers,
        json={"symbol": "TEST", "side": "buy"},
    )
    assert order.status_code == 403

    started = await client.post("/api/v1/system/start", headers=headers)
    assert started.status_code == 200
    assert started.json()["state"] == "running"
    assert started.json()["engines"] == "paper entries and exits"
    stopped = await client.post("/api/v1/system/stop", headers=headers)
    assert stopped.json()["state"] == "stopped"

    logs = await client.get("/api/v1/logs")
    assert logs.status_code == 200
    assert logs.json()["total"] >= 1

    async with app.state.session_factory() as session:
        rows = (
            await session.execute(
                text("SELECT event_type, success, detail FROM audit_events")
            )
        ).all()
    assert any(row.event_type == "login" and row.success for row in rows)
    assert all("password" not in row.detail for row in rows)

    logged_out = await client.post("/api/v1/auth/logout", headers=headers)
    assert logged_out.status_code == 200
    again = await client.get("/api/v1/system/status")
    assert again.status_code == 401


def test_alembic_revision_is_applied():
    from sqlalchemy import create_engine, inspect

    engine = create_engine(get_settings().database_url)
    inspector = inspect(engine)
    with engine.connect() as connection:
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
    assert version == "0003_paper_ledger"
    assert SPEC_TABLES <= set(inspector.get_table_names())
    assert inspector.has_table("audit_events")
