"""Exit rules for an open paper position. Pure functions."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from app.paper.config import PaperConfig
from app.paper.simulator import px

ONE = Decimal(1)


@dataclass(frozen=True)
class ExitLevels:
    stop_price: Decimal
    partial_take_profit_price: Decimal
    take_profit_price: Decimal
    trailing_stop_pct: Decimal


@dataclass(frozen=True)
class ExitDecision:
    reason: str  # stop_loss | trailing_stop | take_profit | partial_take_profit | max_holding | safety
    fraction: Decimal  # share of the current quantity to sell


def levels_for_entry(entry_price: Decimal, config: PaperConfig) -> ExitLevels:
    return ExitLevels(
        stop_price=px(entry_price * (ONE - config.stop_loss_pct)),
        partial_take_profit_price=px(entry_price * (ONE + config.partial_take_profit_pct)),
        take_profit_price=px(entry_price * (ONE + config.take_profit_pct)),
        trailing_stop_pct=config.trailing_stop_pct,
    )


def trailing_stop_price(high_water: Decimal | None, trailing_pct: Decimal | None) -> Decimal | None:
    if high_water is None or trailing_pct is None:
        return None
    return high_water * (ONE - trailing_pct)


def evaluate_exit(
    *,
    price: Decimal,
    stop_price: Decimal | None,
    partial_take_profit_price: Decimal | None,
    take_profit_price: Decimal | None,
    trailing_pct: Decimal | None,
    high_water: Decimal | None,
    partial_taken: bool,
    partial_fraction: Decimal,
    opened_at: datetime | None,
    now: datetime,
    max_holding_hours: int,
    safety_failed: bool = False,
) -> ExitDecision | None:
    """Return the exit to take at `price`, or None.

    Order of checks: hard stop, trailing stop (only after the partial take
    profit, so a fresh entry is not shaken out by its first wick), full take
    profit, partial take profit, safety failure, maximum holding time.
    """
    if stop_price is not None and price <= stop_price:
        return ExitDecision("stop_loss", ONE)
    if partial_taken:
        trail = trailing_stop_price(high_water, trailing_pct)
        if trail is not None and price <= trail:
            return ExitDecision("trailing_stop", ONE)
    if take_profit_price is not None and price >= take_profit_price:
        return ExitDecision("take_profit", ONE)
    if not partial_taken and partial_take_profit_price is not None and price >= partial_take_profit_price:
        return ExitDecision("partial_take_profit", partial_fraction)
    if safety_failed:
        return ExitDecision("safety", ONE)
    if opened_at is not None and now - opened_at >= timedelta(hours=max_holding_hours):
        return ExitDecision("max_holding", ONE)
    return None
