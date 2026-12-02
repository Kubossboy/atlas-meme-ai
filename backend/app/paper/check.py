"""Ledger consistency check. Run after a restore or any manual intervention:

    python -m app.paper.check

Exit code 0 when the book reconciles, 1 when it does not. Read-only.
"""

from __future__ import annotations

import json
import sys
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import PaperLedgerEntry, PaperPosition, PaperTrade
from app.paper.ledger import cash_balance, portfolio, replay_cash


def check(session: Session) -> dict:
    problems: list[str] = []
    deposits = session.scalar(
        select(func.count()).select_from(PaperLedgerEntry).where(PaperLedgerEntry.entry_type == "deposit")
    )
    if deposits == 0:
        return {"ok": True, "detail": "ledger not started yet", "problems": []}
    if deposits != 1:
        problems.append(f"expected one starting deposit, found {deposits}")

    ledger = cash_balance(session)
    replayed = replay_cash(session)
    if ledger != replayed:
        problems.append(f"ledger cash {ledger} differs from replayed fills {replayed}")
    if ledger < 0:
        problems.append(f"cash is negative: {ledger}")

    open_by_token: dict[int, int] = {}
    for position in session.scalars(select(PaperPosition)).all():
        trades = session.scalars(select(PaperTrade).where(PaperTrade.position_id == position.id)).all()
        bought = sum((t.quantity for t in trades if t.side == "buy"), Decimal(0))
        sold = sum((t.quantity for t in trades if t.side == "sell"), Decimal(0))
        if position.quantity != bought - sold:
            problems.append(f"position {position.id}: quantity {position.quantity} != bought {bought} - sold {sold}")
        realized = sum((t.realized_pnl_usd or Decimal(0) for t in trades if t.side == "sell"), Decimal(0))
        if position.realized_pnl_usd != realized:
            problems.append(f"position {position.id}: realized {position.realized_pnl_usd} != trades {realized}")
        if position.status == "closed" and position.quantity != 0:
            problems.append(f"position {position.id} is closed with quantity {position.quantity}")
        if position.status == "open":
            open_by_token[position.token_id] = open_by_token.get(position.token_id, 0) + 1
    for token_id, count in open_by_token.items():
        if count > 1:
            problems.append(f"token {token_id} has {count} open positions")

    state = portfolio(session)
    if state.equity != state.starting_capital + state.realized_pnl + state.unrealized_pnl:
        problems.append("equity does not equal starting capital + realized + unrealized")
    return {"ok": not problems, "problems": problems, "portfolio": state.public()}


def main() -> int:
    from app.collectors.store import session_factory

    session = session_factory()()
    try:
        result = check(session)
    finally:
        session.close()
    print(json.dumps(result, indent=2, default=str))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
