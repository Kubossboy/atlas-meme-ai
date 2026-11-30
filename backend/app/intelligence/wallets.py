"""Wallet performance from explicit events. Uncertain attribution is excluded."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal

MIN_RELIABLE_SAMPLE = 5
CLASS_NEW = "Newly discovered wallet"
CLASS_HIGH = "High-performing wallet"
CLASS_WHALE = "Whale"
CLASS_CONSISTENT = "Consistent trader"
CLASS_MOMENTUM = "Momentum trader"
CLASS_EARLY = "Early trader"
CLASS_CLUSTER = "Suspicious wallet cluster"


def _dec(value) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        return Decimal(str(value))
    except Exception:
        return None


def _reliable(event: dict) -> bool:
    if event.get("attribution_status") != "swap":
        return False
    side = event.get("side")
    return side in {"buy", "sell"} and _dec(event.get("realized_pnl_usd")) is not None


def wilson_interval(wins: int, total: int, z: float = 1.96) -> list[float] | None:
    if total <= 0:
        return None
    p = wins / total
    denom = 1 + z**2 / total
    centre = p + z**2 / (2 * total)
    margin = z * ((p * (1 - p) / total + z**2 / (4 * total**2)) ** 0.5)
    low = max(0.0, (centre - margin) / denom)
    high = min(1.0, (centre + margin) / denom)
    return [round(low, 4), round(high, 4)]


def performance_from_events(events: list[dict], *, in_cluster: bool = False) -> dict:
    reliable = [event for event in events if _reliable(event)]
    excluded = len(events) - len(reliable)
    pnls = [_dec(event["realized_pnl_usd"]) for event in reliable]
    pnls = [value for value in pnls if value is not None]
    wins = [value for value in pnls if value > 0]
    losses = [value for value in pnls if value < 0]
    realized = sum(pnls, Decimal("0")) if pnls else None
    cost = Decimal("0")
    for event in reliable:
        basis = _dec(event.get("cost_basis_usd"))
        if basis is not None:
            cost += basis
    roi = None
    if realized is not None and cost > 0:
        roi = float(realized / cost)
    gross_win = sum(wins, Decimal("0"))
    gross_loss = abs(sum(losses, Decimal("0")))
    profit_factor = None
    if gross_loss > 0:
        profit_factor = float(gross_win / gross_loss)
    elif wins:
        profit_factor = None
    equity = Decimal("0")
    peak = Decimal("0")
    max_dd = Decimal("0")
    for value in pnls:
        equity += value
        peak = max(peak, equity)
        max_dd = max(max_dd, peak - equity)
    durations = [event.get("holding_seconds") for event in reliable if isinstance(event.get("holding_seconds"), (int, float))]
    avg_hold = sum(durations) / len(durations) if durations else None
    times = [event.get("observed_at") for event in reliable if isinstance(event.get("observed_at"), datetime)]
    frequency = None
    if len(times) >= 2:
        span_days = max((max(times) - min(times)).total_seconds() / 86400, 1 / 24)
        frequency = len(pnls) / span_days
    early = [event for event in reliable if event.get("early_entry") is True]
    notionals = [_dec(event.get("notional_usd")) for event in reliable]
    notionals = [value for value in notionals if value is not None]
    unrealized_values = [_dec(event.get("unrealized_pnl_usd")) for event in events if event.get("attribution_status") == "swap"]
    unrealized_values = [value for value in unrealized_values if value is not None]
    unrealized = sum(unrealized_values, Decimal("0")) if unrealized_values else None
    sample = len(pnls)
    reliable_flag = sample >= MIN_RELIABLE_SAMPLE
    win_rate = (len(wins) / sample) if sample else None
    interval = wilson_interval(len(wins), sample) if reliable_flag else None
    returns = [float(value) for value in pnls]
    consistency = None
    if sample >= MIN_RELIABLE_SAMPLE and len(set(returns)) > 1:
        mean = sum(returns) / sample
        var = sum((item - mean) ** 2 for item in returns) / (sample - 1)
        stdev = var**0.5
        if mean != 0:
            consistency = max(0.0, min(1.0, 1 - abs(stdev / mean)))
    classification = _classify(
        reliable=reliable_flag,
        roi=roi,
        profit_factor=profit_factor,
        max_drawdown=float(max_dd) if pnls else None,
        win_rate=win_rate,
        notionals=notionals,
        early=bool(early),
        in_cluster=in_cluster,
        recent_sides=[event.get("side") for event in reliable[-3:]],
        no_losses=bool(wins) and not losses,
    )
    reputation = None
    if reliable_flag and win_rate is not None and (profit_factor is not None or (wins and not losses)):
        factor = profit_factor if profit_factor is not None else 3
        if peak > 0:
            drawdown_penalty = min(1.0, float(max_dd / peak))
        else:
            drawdown_penalty = 0.0
        reputation = round(max(0.0, min(100.0, (win_rate * 40) + (min(factor, 3) / 3 * 40) + ((1 - drawdown_penalty) * 20))), 2)
    return {
        "realized_pnl_usd": float(realized) if realized is not None else None,
        "unrealized_pnl_usd": float(unrealized) if unrealized is not None else None,
        "win_rate": round(win_rate, 4) if win_rate is not None else None,
        "win_rate_interval": interval,
        "roi": round(roi, 4) if roi is not None else None,
        "average_win_usd": float(sum(wins, Decimal("0")) / len(wins)) if wins else None,
        "average_loss_usd": float(sum(losses, Decimal("0")) / len(losses)) if losses else None,
        "profit_factor": round(profit_factor, 4) if profit_factor is not None else None,
        "max_drawdown_usd": float(max_dd) if pnls else None,
        "average_holding_seconds": avg_hold,
        "trade_frequency_per_day": round(frequency, 4) if frequency is not None else None,
        "early_entry_count": len(early),
        "consistency": round(consistency, 4) if consistency is not None else None,
        "reliable_sample_size": sample,
        "excluded_uncertain_events": excluded,
        "reliable": reliable_flag,
        "classification": classification,
        "reputation_score": reputation,
        "recent_activity_count": len(events),
    }


def _classify(*, reliable, roi, profit_factor, max_drawdown, win_rate, notionals, early, in_cluster, recent_sides, no_losses) -> str:
    if in_cluster and not reliable:
        return CLASS_CLUSTER
    if not reliable:
        return CLASS_NEW
    if notionals and max(notionals) >= Decimal("100000"):
        return CLASS_WHALE
    if early and (roi or 0) > 0:
        return CLASS_EARLY
    strong = profit_factor is not None and profit_factor >= 1.5 or no_losses
    if win_rate is not None and win_rate >= 0.6 and strong and (max_drawdown or 0) < 50:
        return CLASS_HIGH
    if win_rate is not None and 0.45 <= win_rate <= 0.7 and (max_drawdown or 0) < 30:
        return CLASS_CONSISTENT
    if recent_sides and all(side == "buy" for side in recent_sides):
        return CLASS_MOMENTUM
    return CLASS_NEW
