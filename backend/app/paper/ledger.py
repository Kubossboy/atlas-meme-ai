"""Paper ledger: cash entries, fills, positions, and portfolio state.

Accounting rules
----------------
* Cash is the sum of `paper_ledger_entries.amount`. The first entry is the
  starting deposit, written once with a fixed idempotency key.
* Buy: cash -= notional + fees. The position's cost basis grows by the same
  amount, so fees are part of the cost.
* Sell of q out of Q: the released cost is cost_basis * q / Q.
  realized = proceeds - fees - released cost. cash += proceeds - fees.
* Unrealized = quantity * mark - remaining cost basis.
* Equity = cash + sum(quantity * mark) = starting capital + realized + unrealized.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    PaperLedgerEntry,
    PaperOrder,
    PaperPosition,
    PaperTrade,
    PortfolioSnapshot,
    TokenSnapshot,
)
from app.paper.config import PaperConfig
from app.paper.risk import BookState
from app.paper.simulator import Fill, MarketQuote, px, usd

ZERO = Decimal(0)
DEPOSIT_KEY = "initial_deposit"


def _dec(value) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        result = Decimal(str(value))
    except Exception:
        return None
    if not result.is_finite():
        return None
    return result


def ensure_initial_deposit(session: Session, config: PaperConfig) -> bool:
    """Write the starting capital once. A restart never writes it again."""
    result = session.execute(
        insert(PaperLedgerEntry)
        .values(
            entry_type="deposit",
            amount=config.starting_capital_usd,
            idempotency_key=DEPOSIT_KEY,
            detail={"note": "starting paper capital"},
        )
        .on_conflict_do_nothing(index_elements=["idempotency_key"])
    )
    return bool(result.rowcount)


def cash_balance(session: Session) -> Decimal:
    total = session.scalar(select(func.coalesce(func.sum(PaperLedgerEntry.amount), 0)))
    return Decimal(total or 0)


def latest_quote(session: Session, token_id: int, now: datetime) -> MarketQuote:
    """Most recent stored observation with a price. Never invents one."""
    snaps = session.scalars(
        select(TokenSnapshot)
        .where(TokenSnapshot.token_id == token_id)
        .order_by(TokenSnapshot.retrieved_at.desc())
        .limit(5)
    ).all()
    for snap in snaps:
        payload = snap.payload or {}
        price = _dec(payload.get("price_usd"))
        if price is None:
            continue
        stamp = snap.observed_at or snap.retrieved_at
        age = None
        if stamp is not None:
            age = Decimal(str(max(0.0, (now - stamp).total_seconds())))
        return MarketQuote(
            price_usd=price,
            liquidity_usd=_dec(payload.get("liquidity_usd")),
            age_seconds=age,
            source=snap.source_provider,
        )
    return MarketQuote(price_usd=None, liquidity_usd=None, age_seconds=None, source="none")


def mark_price(position: PaperPosition) -> Decimal | None:
    return position.last_price if position.last_price is not None else position.entry_price


def open_positions(session: Session) -> list[PaperPosition]:
    return list(
        session.scalars(
            select(PaperPosition).where(PaperPosition.status == "open").order_by(PaperPosition.id)
        ).all()
    )


def _day_start(now: datetime) -> datetime:
    return now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)


@dataclass
class Portfolio:
    cash: Decimal
    positions_value: Decimal
    equity: Decimal
    realized_pnl: Decimal
    unrealized_pnl: Decimal
    fees: Decimal
    slippage: Decimal
    exposure_pct: Decimal
    open_positions: int
    open_token_ids: frozenset[int]
    day_start_equity: Decimal
    daily_pnl: Decimal
    peak_equity: Decimal
    drawdown_pct: Decimal
    starting_capital: Decimal

    def book(self) -> BookState:
        return BookState(
            cash=self.cash,
            equity=self.equity,
            exposure=self.positions_value,
            open_positions=self.open_positions,
            open_token_ids=self.open_token_ids,
            day_start_equity=self.day_start_equity,
            daily_pnl=self.daily_pnl,
        )

    def public(self) -> dict:
        return {
            "cash": str(self.cash),
            "positions_value": str(self.positions_value),
            "equity": str(self.equity),
            "realized_pnl": str(self.realized_pnl),
            "unrealized_pnl": str(self.unrealized_pnl),
            "fees": str(self.fees),
            "slippage": str(self.slippage),
            "exposure_pct": str(self.exposure_pct),
            "open_positions": self.open_positions,
            "day_start_equity": str(self.day_start_equity),
            "daily_pnl": str(self.daily_pnl),
            "peak_equity": str(self.peak_equity),
            "drawdown_pct": str(self.drawdown_pct),
            "starting_capital": str(self.starting_capital),
        }


def portfolio(session: Session, now: datetime | None = None) -> Portfolio:
    now = now or datetime.now(timezone.utc)
    cash = cash_balance(session)
    deposits = Decimal(
        session.scalar(
            select(func.coalesce(func.sum(PaperLedgerEntry.amount), 0)).where(
                PaperLedgerEntry.entry_type == "deposit"
            )
        )
        or 0
    )
    opened = open_positions(session)
    value = ZERO
    unrealized = ZERO
    for position in opened:
        mark = mark_price(position)
        if mark is None:
            mark = ZERO
        position_value = position.quantity * mark
        value += position_value
        unrealized += position_value - position.cost_basis_usd
    realized = Decimal(session.scalar(select(func.coalesce(func.sum(PaperPosition.realized_pnl_usd), 0))) or 0)
    fees = Decimal(session.scalar(select(func.coalesce(func.sum(PaperTrade.fee), 0))) or 0)
    slippage = Decimal(session.scalar(select(func.coalesce(func.sum(PaperTrade.slippage_usd), 0))) or 0)
    equity = cash + value

    day_start = _day_start(now)
    before_today = session.scalar(
        select(PortfolioSnapshot.equity)
        .where(PortfolioSnapshot.captured_at < day_start, PortfolioSnapshot.equity.is_not(None))
        .order_by(PortfolioSnapshot.captured_at.desc())
        .limit(1)
    )
    if before_today is None:
        before_today = session.scalar(
            select(PortfolioSnapshot.equity)
            .where(PortfolioSnapshot.captured_at >= day_start, PortfolioSnapshot.equity.is_not(None))
            .order_by(PortfolioSnapshot.captured_at.asc())
            .limit(1)
        )
    day_start_equity = Decimal(before_today) if before_today is not None else (deposits or equity)
    peak = session.scalar(select(func.max(PortfolioSnapshot.equity)))
    peak_equity = max(Decimal(peak) if peak is not None else ZERO, equity, deposits)
    drawdown = (peak_equity - equity) / peak_equity if peak_equity > 0 else ZERO
    return Portfolio(
        cash=cash,
        positions_value=value,
        equity=equity,
        realized_pnl=realized,
        unrealized_pnl=unrealized,
        fees=fees,
        slippage=slippage,
        exposure_pct=(value / equity) if equity > 0 else ZERO,
        open_positions=len(opened),
        open_token_ids=frozenset(position.token_id for position in opened),
        day_start_equity=day_start_equity,
        daily_pnl=equity - day_start_equity,
        peak_equity=peak_equity,
        drawdown_pct=drawdown,
        starting_capital=deposits,
    )


def record_snapshot(session: Session, now: datetime) -> PortfolioSnapshot:
    state = portfolio(session, now)
    row = PortfolioSnapshot(
        cash=state.cash,
        equity=state.equity,
        positions_value=state.positions_value,
        realized_pnl=state.realized_pnl,
        unrealized_pnl=state.unrealized_pnl,
        fees=state.fees,
        slippage=state.slippage,
        exposure=state.positions_value,
        daily_pnl=state.daily_pnl,
        drawdown_pct=state.drawdown_pct,
        open_positions=state.open_positions,
        detail={"exposure_pct": str(state.exposure_pct), "peak_equity": str(state.peak_equity)},
        captured_at=now,
    )
    session.add(row)
    return row


def _ledger(session: Session, entry_type: str, amount: Decimal, key: str, order: PaperOrder, trade: PaperTrade) -> None:
    session.add(
        PaperLedgerEntry(
            entry_type=entry_type,
            amount=amount,
            idempotency_key=key,
            order_id=order.id,
            trade_id=trade.id,
            detail={},
        )
    )


def apply_buy(
    session: Session,
    *,
    order: PaperOrder,
    position: PaperPosition,
    fill: Fill,
    now: datetime,
) -> PaperTrade:
    trade = PaperTrade(
        order_id=order.id,
        position_id=position.id,
        side="buy",
        price=fill.price,
        quantity=fill.quantity,
        notional_usd=fill.notional_usd,
        fee=fill.fee_usd,
        slippage_usd=fill.slippage_usd,
        fee_breakdown=fill.fee_breakdown,
        realized_pnl_usd=None,
        executed_at=now,
    )
    session.add(trade)
    session.flush()
    _ledger(session, "buy", -fill.notional_usd, f"trade:{trade.id}:principal", order, trade)
    _ledger(session, "fee", -fill.fee_usd, f"trade:{trade.id}:fee", order, trade)
    position.quantity += fill.quantity
    position.initial_quantity += fill.quantity
    position.cost_basis_usd += fill.notional_usd + fill.fee_usd
    position.fees_usd += fill.fee_usd
    position.slippage_usd += fill.slippage_usd
    position.entry_price = px((position.cost_basis_usd - position.fees_usd) / position.quantity)
    position.updated_at = now
    order.filled_quantity += fill.quantity
    order.average_price = fill.price
    order.updated_at = now
    return trade


def apply_sell(
    session: Session,
    *,
    order: PaperOrder,
    position: PaperPosition,
    fill: Fill,
    now: datetime,
) -> PaperTrade:
    if fill.quantity > position.quantity:
        raise ValueError("sell quantity exceeds the open position")
    released = usd(position.cost_basis_usd * fill.quantity / position.quantity)
    if fill.quantity == position.quantity:
        released = position.cost_basis_usd
    realized = fill.notional_usd - fill.fee_usd - released
    trade = PaperTrade(
        order_id=order.id,
        position_id=position.id,
        side="sell",
        price=fill.price,
        quantity=fill.quantity,
        notional_usd=fill.notional_usd,
        fee=fill.fee_usd,
        slippage_usd=fill.slippage_usd,
        fee_breakdown=fill.fee_breakdown,
        realized_pnl_usd=realized,
        executed_at=now,
    )
    session.add(trade)
    session.flush()
    _ledger(session, "sell", fill.notional_usd, f"trade:{trade.id}:principal", order, trade)
    _ledger(session, "fee", -fill.fee_usd, f"trade:{trade.id}:fee", order, trade)
    position.quantity -= fill.quantity
    position.cost_basis_usd -= released
    position.realized_pnl_usd += realized
    position.fees_usd += fill.fee_usd
    position.slippage_usd += fill.slippage_usd
    position.updated_at = now
    order.filled_quantity += fill.quantity
    order.average_price = fill.price
    order.updated_at = now
    return trade


def replay_cash(session: Session) -> Decimal:
    """Rebuild cash from deposits and fills, independent of the ledger sum."""
    deposits = Decimal(
        session.scalar(
            select(func.coalesce(func.sum(PaperLedgerEntry.amount), 0)).where(
                PaperLedgerEntry.entry_type == "deposit"
            )
        )
        or 0
    )
    cash = deposits
    for trade in session.scalars(select(PaperTrade).order_by(PaperTrade.id)).all():
        if trade.side == "buy":
            cash -= trade.notional_usd + trade.fee
        else:
            cash += trade.notional_usd - trade.fee
    return cash
