"""Paper performance statistics from closed positions and portfolio snapshots.

These describe what the simulated book did. They are not evidence that a
strategy is profitable: the sample is small, in-sample, and simulated.
"""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal

ZERO = Decimal(0)


def max_drawdown(equity_series: list[Decimal]) -> Decimal | None:
    """Largest peak-to-trough fall as a fraction of the peak."""
    if not equity_series:
        return None
    peak = equity_series[0]
    worst = ZERO
    for value in equity_series:
        if value > peak:
            peak = value
        if peak > 0:
            drop = (peak - value) / peak
            if drop > worst:
                worst = drop
    return worst


def trade_stats(realized: list[Decimal], starting_capital: Decimal | None) -> dict:
    wins = [value for value in realized if value > 0]
    losses = [value for value in realized if value <= 0]
    gross_profit = sum(wins, ZERO)
    gross_loss = -sum(losses, ZERO)
    total = sum(realized, ZERO)
    count = len(realized)
    return {
        "closed_trades": count,
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": str(Decimal(len(wins)) / count) if count else None,
        "total_realized_pnl": str(total),
        "roi": str(total / starting_capital) if starting_capital and starting_capital > 0 else None,
        "profit_factor": str(gross_profit / gross_loss) if gross_loss > 0 else None,
        "average_win": str(gross_profit / len(wins)) if wins else None,
        "average_loss": str(-gross_loss / len(losses)) if losses else None,
        "gross_profit": str(gross_profit),
        "gross_loss": str(gross_loss),
    }


def performance(
    closed: list[dict],
    equity_series: list[Decimal],
    starting_capital: Decimal | None,
) -> dict:
    """`closed` rows: {"realized_pnl": Decimal, "strategy": str, "exit_reason": str}."""
    overall = trade_stats([row["realized_pnl"] for row in closed], starting_capital)
    drawdown = max_drawdown(equity_series)
    overall["max_drawdown_pct"] = str(drawdown) if drawdown is not None else None
    by_strategy: dict[str, list[Decimal]] = defaultdict(list)
    by_exit: dict[str, int] = defaultdict(int)
    for row in closed:
        by_strategy[row["strategy"]].append(row["realized_pnl"])
        by_exit[row["exit_reason"] or "unknown"] += 1
    return {
        "overall": overall,
        "strategies": [
            {"strategy": name, **trade_stats(values, starting_capital)}
            for name, values in sorted(by_strategy.items())
        ],
        "exit_reasons": dict(sorted(by_exit.items())),
        "note": "Simulated, in-sample paper results. Not evidence of real profitability.",
    }
