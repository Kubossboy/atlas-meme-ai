"""Retention policy from the master spec. Enforcement is not active in Phase 1."""

POLICY = {
    "token_snapshots": "90 days",
    "liquidity_snapshots": "90 days",
    "market_events": "90 days",
    "social_posts": "180 days",
    "system_logs": "180 days",
    "audit_events": "365 days",
    "paper_orders": "indefinite",
    "paper_trades": "indefinite",
    "paper_positions": "indefinite",
    "trading_signals": "indefinite",
    "portfolio_snapshots": "indefinite",
}


def status() -> dict:
    return {
        "status": "unavailable",
        "detail": "not implemented/unavailable",
        "policy": POLICY,
        "enforcement": "defined only; no rows are deleted in Phase 1",
    }
