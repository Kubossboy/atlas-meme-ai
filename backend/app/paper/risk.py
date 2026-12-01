"""Position sizing and entry risk limits. Pure functions on Decimal values."""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal

from app.paper.config import PaperConfig

ZERO = Decimal(0)


@dataclass(frozen=True)
class BookState:
    cash: Decimal
    equity: Decimal
    exposure: Decimal  # market value of open positions
    open_positions: int
    open_token_ids: frozenset[int]
    day_start_equity: Decimal
    daily_pnl: Decimal


@dataclass
class SizingDecision:
    allowed: bool
    notional_usd: Decimal = ZERO
    reasons: list[str] = field(default_factory=list)
    limits: dict = field(default_factory=dict)


def daily_loss_breached(book: BookState, config: PaperConfig) -> bool:
    if book.day_start_equity <= 0:
        return False
    return book.daily_pnl <= -(book.day_start_equity * config.daily_loss_limit_pct)


def size_entry(book: BookState, token_id: int, config: PaperConfig) -> SizingDecision:
    """Decide whether a new position may open and how much USD to spend.

    Risk-based size: equity * risk_per_trade / stop distance, so a stop-loss
    exit loses about `risk_per_trade` of equity before slippage and fees.
    It is then capped by maximum position size, remaining exposure room, and
    cash after a fee reserve.
    """
    decision = SizingDecision(allowed=False)
    if token_id in book.open_token_ids:
        decision.reasons.append("token concentration: a position in this token is already open")
    if book.open_positions >= config.max_open_positions:
        decision.reasons.append(f"maximum open positions reached ({config.max_open_positions})")
    if daily_loss_breached(book, config):
        decision.reasons.append("daily loss limit reached")
    if book.equity <= 0:
        decision.reasons.append("equity is not positive")
    if decision.reasons:
        return decision

    risk_pct = min(config.risk_per_trade_pct, config.max_risk_per_trade_pct)
    risk_size = book.equity * risk_pct / config.stop_loss_pct
    position_cap = book.equity * config.max_position_pct
    exposure_room = book.equity * config.max_portfolio_exposure_pct - book.exposure
    fee_reserve = config.network_fee_usd + config.priority_fee_usd
    cash_room = (book.cash - fee_reserve) / (Decimal(1) + config.swap_fee_bps / Decimal(10000))
    notional = min(risk_size, position_cap, exposure_room, cash_room)
    decision.limits = {
        "risk_size_usd": str(risk_size),
        "position_cap_usd": str(position_cap),
        "exposure_room_usd": str(exposure_room),
        "cash_room_usd": str(cash_room),
    }
    if exposure_room < config.min_order_usd:
        decision.reasons.append("maximum portfolio exposure reached")
        return decision
    if cash_room < config.min_order_usd:
        decision.reasons.append("not enough cash")
        return decision
    if notional < config.min_order_usd:
        decision.reasons.append("position size below minimum order")
        return decision
    decision.allowed = True
    decision.notional_usd = notional
    return decision
