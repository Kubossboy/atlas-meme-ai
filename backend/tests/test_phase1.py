import os
import re
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import text

from app.config import Settings, get_settings
from app.execution import gateway
from app.main import app
from app.providers import ADAPTERS, ProviderUnavailable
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
    assert status["paper_ledger"] == "not_implemented"


@pytest.mark.asyncio
async def test_adapters_are_unavailable():
    assert ADAPTERS
    for adapter in ADAPTERS.values():
        status = await adapter.status()
        assert status.status == "unavailable"
        assert "not implemented/unavailable" in status.detail
        with pytest.raises(ProviderUnavailable):
            await adapter.fetch({})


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
    assert body["phase"] == 1
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["redis"]["status"] == "ok"
    assert body["checks"]["worker"]["status"] == "ok"


async def test_auth_and_overview(client):
    denied = await client.get("/api/overview")
    assert denied.status_code == 401

    bad = await client.post(
        "/api/auth/login",
        json={"username": "atlas", "password": "wrong-password"},
    )
    assert bad.status_code == 401

    secret = await client.post(
        "/api/auth/login",
        json={
            "username": "atlas",
            "password": "atlas-local-dev",
            "private_key": "never",
        },
    )
    assert secret.status_code == 400

    ok = await client.post(
        "/api/auth/login",
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert ok.status_code == 200
    assert ok.json()["authenticated"] is True
    assert "atlas_session" in ok.cookies

    overview = await client.get("/api/overview")
    assert overview.status_code == 200
    payload = overview.json()
    assert payload["username"] == "atlas"
    assert payload["health"]["checks"]["database"]["status"] == "ok"
    assert payload["execution"]["signing"] == "disabled"
    assert payload["modules"]
    assert all(item["status"] == "unavailable" for item in payload["modules"])
    assert all(item["status"] == "unavailable" for item in payload["providers"])

    fetch = await client.post("/api/providers/market_data/fetch")
    assert fetch.status_code == 501
    assert "not implemented/unavailable" in fetch.json()["detail"]

    order = await client.post(
        "/api/execution/orders",
        json={"symbol": "TEST", "side": "buy"},
    )
    assert order.status_code == 403

    async with app.state.session_factory() as session:
        rows = (
            await session.execute(
                text("SELECT event_type, success, detail FROM audit_events")
            )
        ).all()
    assert any(row.event_type == "login" and row.success for row in rows)
    assert all("password" not in row.detail for row in rows)

    logged_out = await client.post("/api/auth/logout")
    assert logged_out.status_code == 200
    again = await client.get("/api/overview")
    assert again.status_code == 401


def test_alembic_revision_is_applied():
    from sqlalchemy import create_engine, inspect

    engine = create_engine(get_settings().database_url)
    with engine.connect() as connection:
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
    assert version == "0001_initial"
    assert inspect(engine).has_table("audit_events")
