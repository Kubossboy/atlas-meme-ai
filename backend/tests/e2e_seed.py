"""Seed a dedicated end-to-end database with the deterministic test fixtures.

Run from `backend/` against an empty e2e database only (never the live one):

    DATABASE_URL=...atlas_e2e python -m tests.e2e_seed

It stores one fresh token snapshot and one BUY signal for an enabled strategy,
then runs one paper cycle so an open position exists. Prices are the fixture
values used by the unit tests, not market data.
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone

from sqlalchemy import func, select, text

from app.collectors.store import session_factory
from app.config import get_settings
from app.models import PaperLedgerEntry, StrategyVersion, TradingStrategy
from app.paper.engine import run_cycle
from tests.test_paper import MINT, _buy_signal, _seed_market, _set_state


def main() -> int:
    url = get_settings().database_url
    if "e2e" not in url.rsplit("/", 1)[-1]:
        print("refusing to seed: DATABASE_URL must name an e2e database", file=sys.stderr)
        return 2
    session = session_factory()()
    try:
        if session.scalar(select(func.count()).select_from(PaperLedgerEntry)):
            print("refusing to seed: the e2e database already has a ledger", file=sys.stderr)
            return 2
        session.execute(text("SELECT 1"))
        strategy = TradingStrategy(name="multi-signal", enabled=True)
        session.add(strategy)
        session.flush()
        version = StrategyVersion(strategy_id=strategy.id, version=1, config={"fixture": True}, approved=False)
        session.add(version)
        session.flush()
        token = _seed_market(session, at=datetime.now(timezone.utc), source="e2e-fixture")
        signal = _buy_signal(session, token.id, score=82)
        signal.strategy_version_id = version.id
        _set_state(session, "running")
        result = run_cycle(session)
        session.commit()
    finally:
        session.close()
    opened = [item for item in result.get("entries", []) if item.get("action") == "opened"]
    print(f"seeded {MINT}: {len(opened)} position(s) opened")
    return 0 if opened else 1


if __name__ == "__main__":
    raise SystemExit(main())
