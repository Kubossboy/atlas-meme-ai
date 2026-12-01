"""Phase 7: retention enforcement, production guards, and the ledger check."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.collectors.store import session_factory, store_posts
from app.config import Settings
from app.models import (
    AuditEvent,
    MarketEvent,
    PaperLedgerEntry,
    PaperPosition,
    PaperTrade,
    PortfolioSnapshot,
    SocialCall,
    SocialPost,
    SystemLog,
    TokenSnapshot,
    TradingSignal,
)
from app.paper.check import check
from app.paper.engine import run_cycle
from app.retention import enforce
from tests.test_paper import MINT, _buy_signal, _seed_market, _set_state


def _production(monkeypatch, database_url: str) -> None:
    monkeypatch.setenv("ATLAS_ENV", "production")
    monkeypatch.setenv("DASHBOARD_USERNAME", "owner")
    monkeypatch.setenv("DASHBOARD_PASSWORD", "a-long-unique-password-123")
    monkeypatch.setenv("SESSION_SECRET", "x" * 48)
    monkeypatch.setenv("DATABASE_URL", database_url)


def test_production_refuses_the_sample_database_password(monkeypatch):
    _production(monkeypatch, "postgresql+psycopg://atlas:atlas@127.0.0.1:5432/atlas")
    with pytest.raises(ValidationError, match="POSTGRES_PASSWORD"):
        Settings()
    _production(monkeypatch, "postgresql+psycopg://atlas:Zq8-unique@127.0.0.1:5432/atlas")
    assert Settings().atlas_env == "production"


async def test_retention_deletes_old_observations_and_keeps_trading_records(client):
    now = datetime.now(timezone.utc)
    old = now - timedelta(days=200)
    session = session_factory()()
    try:
        token = _seed_market(session, at=old, source="old")
        session.flush()
        for snap in session.scalars(select(TokenSnapshot)).all():
            snap.retrieved_at = old
        _seed_market(session, at=now, source="new")
        session.add(MarketEvent(token_id=None, event_type="market_regime", source_provider="atlas", retrieved_at=old, payload={}))
        session.add(SystemLog(level="info", event_type="old", message="old", detail={}, created_at=old))
        session.add(SystemLog(level="info", event_type="new", message="new", detail={}))
        session.add(AuditEvent(event_type="old", actor="x", success=True, detail={}, created_at=now - timedelta(days=400)))
        store_posts(
            session,
            [
                {"provider": "x", "external_id": f"p{n}", "author_id": "1", "text": "t", "published_at": old, "retrieved_at": old, "quality": "live"}
                for n in range(2)
            ],
        )
        cited = session.scalar(select(SocialPost).where(SocialPost.external_id == "p0"))
        session.add(SocialCall(post_id=cited.id, account_id=cited.account_id, token_id=token.id, mint=MINT, evidence="ca"))
        # Trading records older than every period.
        signal = _buy_signal(session, token.id)
        signal.created_at = old
        session.add(PortfolioSnapshot(cash=Decimal(500), equity=Decimal(500), captured_at=old))
        session.commit()

        deleted = enforce(session, now)
        session.commit()
        assert deleted["token_snapshots"] == 1
        assert deleted["market_events"] == 1
        assert deleted["system_logs"] == 1
        assert deleted["audit_events"] == 1
        assert deleted["social_posts"] == 1  # the post that produced a call is kept
        assert session.scalar(select(func.count()).select_from(TokenSnapshot)) == 1
        assert session.scalar(select(func.count()).select_from(SocialPost)) == 1
        assert session.scalar(select(func.count()).select_from(TradingSignal)) == 1
        assert session.scalar(select(func.count()).select_from(PortfolioSnapshot)) == 1
        assert enforce(session, now) == {key: 0 for key in deleted}
    finally:
        session.close()


async def test_ledger_check_passes_on_a_real_book_and_catches_tampering(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        assert check(session)["detail"] == "ledger not started yet"
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        _seed_market(session, price="0.008", at=t0 + timedelta(seconds=60), source="drop")
        run_cycle(session, t0 + timedelta(seconds=70))
        session.commit()
        result = check(session)
        assert result["ok"], result["problems"]
        assert session.scalar(select(func.count()).select_from(PaperTrade)) == 2

        # A stray cash entry no fill explains is caught.
        session.add(PaperLedgerEntry(entry_type="adjustment", amount=Decimal("1"), idempotency_key="stray", detail={}))
        position = session.scalar(select(PaperPosition))
        position.quantity = Decimal("1")
        session.flush()
        broken = check(session)
        assert not broken["ok"]
        assert any("replayed fills" in problem for problem in broken["problems"])
        assert any("is closed with quantity" in problem for problem in broken["problems"])
        session.rollback()
    finally:
        session.close()


def test_origin_rule_allows_same_site_and_refuses_cross_site():
    from app.auth import origin_allowed
    from app.config import get_settings

    settings = get_settings()
    assert origin_allowed(None, "anything", settings)
    assert origin_allowed("http://127.0.0.1:43123", "127.0.0.1:8741", settings)  # configured
    assert origin_allowed("https://calm-river.trycloudflare.com", "calm-river.trycloudflare.com", settings)
    assert not origin_allowed("https://evil.example", "calm-river.trycloudflare.com", settings)
    assert not origin_allowed("https://evil.example", None, settings)
    assert not origin_allowed("javascript://calm-river.trycloudflare.com", "calm-river.trycloudflare.com", settings)


async def test_login_through_a_tunnel_hostname_works_without_cors_config(client):
    host = "calm-river.trycloudflare.com"
    csrf = (await client.get("/api/v1/auth/csrf", headers={"host": host})).json()["csrf_token"]
    ok = await client.post(
        "/api/v1/auth/login",
        headers={"host": host, "origin": f"https://{host}", "X-CSRF-Token": csrf},
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert ok.status_code == 200
    cross = await client.post(
        "/api/v1/auth/logout",
        headers={"host": host, "origin": "https://evil.example", "X-CSRF-Token": csrf},
    )
    assert cross.status_code == 403
