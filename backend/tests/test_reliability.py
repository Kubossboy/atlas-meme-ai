"""Section 17 reliability: outages, rate limits, restarts, duplicates, stale and partial data, reconnection."""

from datetime import datetime, timedelta, timezone

import httpx
import pytest
import redis
from sqlalchemy import create_engine, func, select, text

from app.collectors.jobs import collect_dexscreener, collect_jupiter, run_paper_cycle
from app.collectors.store import session_factory, store_market_rows, store_posts, store_wallet_events
from app.config import get_settings
from app.models import (
    PaperLedgerEntry,
    PaperOrder,
    PaperPosition,
    ProviderStatus,
    SocialPost,
    Token,
    TokenSnapshot,
    WalletTransaction,
)
from app.paper.engine import CYCLE_LOCK_ID, run_cycle
from app.providers.http import ProviderRequestError, request_json
from tests.test_paper import MINT, _buy_signal, _seed_market, _set_state


def _no_sleep(_seconds: float) -> None:
    return None


def _status(session, provider_id: str) -> ProviderStatus:
    return session.scalar(select(ProviderStatus).where(ProviderStatus.provider_id == provider_id))


async def test_provider_outage_stores_nothing_and_reports_unavailable(client):
    calls = {"n": 0}

    def down(url, *, headers, params, timeout):
        calls["n"] += 1
        return httpx.Response(503, json={"error": "maintenance"})

    def unreachable(url, *, headers, params, timeout):
        raise httpx.ConnectError("connection refused")

    assert collect_dexscreener(send=down, sleep=_no_sleep)["written"] == 0
    assert calls["n"] == 3  # retried with backoff, then gave up
    assert collect_jupiter(send=unreachable, sleep=_no_sleep)["written"] == 0

    session = session_factory()()
    try:
        assert session.scalar(select(func.count()).select_from(Token)) == 0
        assert session.scalar(select(func.count()).select_from(TokenSnapshot)) == 0
        dex = _status(session, "dexscreener")
        jup = _status(session, "jupiter")
        assert dex.status == "unavailable" and dex.detail == "http 503"
        assert jup.status == "unavailable" and jup.detail == "ConnectError"
    finally:
        session.close()

    # The dashboard reports the outage instead of stale "live" data.
    csrf = (await client.get("/api/v1/auth/csrf")).json()["csrf_token"]
    await client.post(
        "/api/v1/auth/login",
        headers={"X-CSRF-Token": csrf},
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    providers = {row["id"]: row for row in (await client.get("/api/v1/providers/status")).json()["items"]}
    assert providers["dexscreener"]["status"] == "unavailable"
    assert providers["jupiter"]["status"] == "unavailable"


async def test_outage_after_entry_keeps_position_and_blocks_new_entries(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        run_cycle(session, t0)
        session.commit()
        # No new data for ten minutes: every quote is stale.
        other = _seed_market(session, mint="9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", at=t0, source="other")
        fresh = _buy_signal(session, other.id)
        result = run_cycle(session, t0 + timedelta(minutes=10))
        session.commit()
        assert result["exits"][0]["action"] == "deferred"
        entry = next(item for item in result["entries"] if item["signal_id"] == fresh.id)
        assert entry["action"] == "refused"
        assert "stale market data" in entry["reason"]
        assert session.scalar(select(func.count()).select_from(PaperPosition)) == 1
        position = session.scalar(select(PaperPosition))
        assert position.status == "open"
        assert position.stop_price is not None
    finally:
        session.close()


def test_provider_rate_limit_refuses_without_calling_the_provider():
    client = redis.Redis.from_url(get_settings().redis_url)
    for key in client.scan_iter("atlas:provider-rate:ratelimit-test*"):
        client.delete(key)
    calls = {"n": 0}

    def send(url, *, headers, params, timeout):
        calls["n"] += 1
        return httpx.Response(200, json={"ok": True})

    for _ in range(2):
        request_json(
            "ratelimit-test",
            "https://example.test",
            rate_limit_per_minute=2,
            redis_client=client,
            send=send,
            sleep=_no_sleep,
        )
    with pytest.raises(ProviderRequestError) as refused:
        request_json(
            "ratelimit-test",
            "https://example.test",
            rate_limit_per_minute=2,
            redis_client=client,
            send=send,
            sleep=_no_sleep,
        )
    assert refused.value.detail == "local rate limit"
    assert calls["n"] == 2


def test_provider_429_is_retried_after_retry_after():
    waits: list[float] = []
    responses = iter(
        [
            httpx.Response(429, headers={"retry-after": "3"}),
            httpx.Response(200, json={"ok": True}),
        ]
    )

    def send(url, *, headers, params, timeout):
        return next(responses)

    assert request_json("x", "https://example.test", send=send, sleep=waits.append) == {"ok": True}
    assert waits == [3.0]


async def test_api_rate_limit_returns_429(client):
    limit = get_settings().api_rate_limit_per_minute
    codes = [(await client.get("/api/v1/auth/csrf")).status_code for _ in range(limit + 1)]
    assert codes[:limit] == [200] * limit
    assert codes[-1] == 429
    limited = await client.get("/api/v1/auth/csrf")
    assert limited.json() == {"detail": "rate limit exceeded"}


async def test_concurrent_cycles_do_not_trade_twice(client):
    """A duplicate Celery task while a cycle holds the lock is skipped."""
    t0 = datetime.now(timezone.utc)
    first = session_factory()()
    second = session_factory()()
    try:
        token = _seed_market(first, at=t0)
        _buy_signal(first, token.id)
        _set_state(first, "running")
        first.commit()
        result = run_cycle(first, t0)  # holds the advisory lock until commit
        skipped = run_cycle(second, t0)
        assert skipped == {"skipped": "another paper cycle holds the lock"}
        first.commit()
        second.rollback()
        assert first.scalar(select(func.count()).select_from(PaperOrder)) == 1
        assert result["entries"][0]["action"] == "opened"
    finally:
        first.close()
        second.close()
    assert CYCLE_LOCK_ID > 0


async def test_worker_restart_through_the_celery_job_keeps_the_book(client):
    t0 = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        token = _seed_market(session, at=t0)
        _buy_signal(session, token.id)
        _set_state(session, "running")
        session.commit()
    finally:
        session.close()
    first = run_paper_cycle()
    assert first["entries"][0]["action"] == "opened"
    for _ in range(3):  # three "restarts"
        again = run_paper_cycle()
        assert again["entries"][0]["action"] == "already_handled"
    session = session_factory()()
    try:
        assert session.scalar(select(func.count()).select_from(PaperPosition)) == 1
        deposits = session.scalar(
            select(func.count()).select_from(PaperLedgerEntry).where(PaperLedgerEntry.entry_type == "deposit")
        )
        assert deposits == 1
    finally:
        session.close()


async def test_duplicate_wallet_events_and_posts_are_stored_once(client):
    now = datetime.now(timezone.utc)
    event = {
        "provider": "solana_rpc",
        "address": "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
        "signature": "dup-signature-1",
        "observed_at": now,
        "retrieved_at": now,
        "quality": "delayed",
        "attribution_status": "uncertain",
    }
    post = {
        "provider": "x",
        "external_id": "dup-post-1",
        "author_id": "42",
        "text": "hello",
        "published_at": now,
        "retrieved_at": now,
        "quality": "live",
    }
    session = session_factory()()
    try:
        assert store_wallet_events(session, [event, dict(event)]) == 1
        assert store_wallet_events(session, [event]) == 0
        assert store_posts(session, [post, dict(post)]) == 1
        assert store_posts(session, [post]) == 0
        session.commit()
        assert session.scalar(select(func.count()).select_from(WalletTransaction)) == 1
        assert session.scalar(select(func.count()).select_from(SocialPost)) == 1
    finally:
        session.close()


async def test_partial_data_stays_null_and_cannot_be_traded(client):
    now = datetime.now(timezone.utc)
    session = session_factory()()
    try:
        store_market_rows(
            session,
            [
                {
                    "provider": "dexscreener",
                    "source_id": "partial",
                    "mint": MINT,
                    "symbol": "PART",
                    "price_usd": "0.01",
                    "liquidity_usd": None,
                    "quality": "live",
                    "observed_at": now,
                    "retrieved_at": now,
                }
            ],
        )
        token = session.scalar(select(Token).where(Token.mint == MINT))
        snap = session.scalar(select(TokenSnapshot).where(TokenSnapshot.token_id == token.id))
        assert snap.payload["liquidity_usd"] is None  # not replaced by zero
        _buy_signal(session, token.id)
        _set_state(session, "running")
        result = run_cycle(session, now)
        session.commit()
        assert result["entries"][0]["action"] == "refused"
        assert "missing liquidity" in result["entries"][0]["reason"]
        assert session.scalar(select(func.count()).select_from(PaperOrder)) == 0
    finally:
        session.close()


async def test_database_reconnects_after_connections_are_killed(client):
    """Postgres restarts drop pooled connections; pre-ping replaces them."""
    session = session_factory()()
    session.execute(text("SELECT 1"))
    session.close()

    admin = create_engine(get_settings().database_url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        killed = connection.execute(
            text(
                "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity "
                "WHERE datname = current_database() AND pid <> pg_backend_pid()"
            )
        ).scalar()
    admin.dispose()
    assert killed >= 1

    session = session_factory()()
    try:
        assert session.execute(text("SELECT 1")).scalar() == 1
    finally:
        session.close()
    # The API's async pool recovers too.
    health = await client.get("/health")
    assert health.json()["checks"]["database"]["status"] == "ok"
