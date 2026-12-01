"""Retention policy from the master spec, enforced by a daily worker job.

Only observation and log tables are pruned. Signals, orders, positions,
trades, the cash ledger, and portfolio snapshots are kept indefinitely so
every simulated trade stays reproducible from its recorded events.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, exists, select
from sqlalchemy.orm import Session

from app.models import (
    AuditEvent,
    LiquiditySnapshot,
    MarketEvent,
    SocialCall,
    SocialPost,
    SystemLog,
    TokenSnapshot,
)

POLICY = {
    "token_snapshots": "90 days",
    "liquidity_snapshots": "90 days",
    "market_events": "90 days",
    "social_posts": "180 days (posts that produced a call are kept)",
    "system_logs": "180 days",
    "audit_events": "365 days",
    "trading_signals": "indefinite",
    "paper_orders": "indefinite",
    "paper_trades": "indefinite",
    "paper_positions": "indefinite",
    "paper_ledger_entries": "indefinite",
    "portfolio_snapshots": "indefinite",
}

DAYS = {
    "token_snapshots": 90,
    "liquidity_snapshots": 90,
    "market_events": 90,
    "social_posts": 180,
    "system_logs": 180,
    "audit_events": 365,
}

BATCH = 5000


def _prune(session: Session, model, column, cutoff: datetime, extra=None) -> int:
    """Delete in batches so a large first run does not hold long locks."""
    total = 0
    while True:
        ids = select(model.id).where(column < cutoff)
        if extra is not None:
            ids = ids.where(extra)
        batch = session.scalars(ids.limit(BATCH)).all()
        if not batch:
            return total
        session.execute(delete(model).where(model.id.in_(batch)))
        session.flush()
        total += len(batch)


def enforce(session: Session, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)

    def cutoff(table: str) -> datetime:
        return now - timedelta(days=DAYS[table])

    deleted = {
        "token_snapshots": _prune(session, TokenSnapshot, TokenSnapshot.retrieved_at, cutoff("token_snapshots")),
        "liquidity_snapshots": _prune(
            session, LiquiditySnapshot, LiquiditySnapshot.retrieved_at, cutoff("liquidity_snapshots")
        ),
        "market_events": _prune(session, MarketEvent, MarketEvent.retrieved_at, cutoff("market_events")),
        "social_posts": _prune(
            session,
            SocialPost,
            SocialPost.retrieved_at,
            cutoff("social_posts"),
            extra=~exists().where(SocialCall.post_id == SocialPost.id),
        ),
        "system_logs": _prune(session, SystemLog, SystemLog.created_at, cutoff("system_logs")),
        "audit_events": _prune(session, AuditEvent, AuditEvent.created_at, cutoff("audit_events")),
    }
    return deleted


def status() -> dict:
    return {
        "status": "ok",
        "detail": "enforced daily by the worker (atlas.retention)",
        "policy": POLICY,
        "enforcement": "observation and log rows past their period are deleted; trading records are never deleted",
    }
