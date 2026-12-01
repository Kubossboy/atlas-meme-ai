"""Market regime from stored SOL prices and collected token liquidity."""

from __future__ import annotations

import math

MIN_TRADEABLE_LIQUIDITY_USD = 10_000
MIN_TRADEABLE_TOKENS = 3


def regime_from_observations(
    sol_prices: list[float],
    *,
    median_liquidity_usd: float | None,
    new_token_count: int,
    tradeable_token_count: int | None = None,
) -> dict:
    """`median_liquidity_usd` is the median over tradeable tokens when
    `tradeable_token_count` is given (tokens with at least $10,000 liquidity).
    Fresh launches with tiny pools no longer drag the whole market to NO TRADE;
    they are still refused one by one by the paper engine's minimum liquidity.
    """
    if len(sol_prices) < 2:
        return {
            "regime": "insufficient data",
            "recommendation": "NO TRADE",
            "sol_return": None,
            "sol_volatility": None,
            "median_liquidity_usd": median_liquidity_usd,
            "new_token_count": new_token_count,
            "tradeable_token_count": tradeable_token_count,
            "reasons": ["fewer than two SOL prices are stored"],
        }
    first = sol_prices[0]
    last = sol_prices[-1]
    sol_return = (last / first) - 1 if first else None
    rets = []
    for prev, nxt in zip(sol_prices, sol_prices[1:]):
        if prev:
            rets.append((nxt / prev) - 1)
    vol = None
    if len(rets) >= 2:
        mean = sum(rets) / len(rets)
        vol = math.sqrt(sum((item - mean) ** 2 for item in rets) / (len(rets) - 1))
    reasons: list[str] = []
    recommendation = "TRADEABLE"
    if tradeable_token_count is not None and tradeable_token_count < MIN_TRADEABLE_TOKENS:
        reasons.append(
            f"only {tradeable_token_count} collected tokens have at least "
            f"${MIN_TRADEABLE_LIQUIDITY_USD:,} liquidity; {MIN_TRADEABLE_TOKENS} are required"
        )
        recommendation = "NO TRADE"
        regime = "low-liquidity"
    elif median_liquidity_usd is not None and median_liquidity_usd < MIN_TRADEABLE_LIQUIDITY_USD:
        reasons.append("median collected liquidity is below $10,000")
        recommendation = "NO TRADE"
        regime = "low-liquidity"
    elif sol_return is not None and sol_return <= -0.08:
        reasons.append("SOL price fell at least 8 percent across stored observations")
        recommendation = "NO TRADE"
        regime = "weak market"
    elif vol is not None and vol >= 0.05:
        reasons.append("SOL observation-to-observation volatility is high")
        regime = "high-volatility"
    elif sol_return is not None and sol_return >= 0.03:
        reasons.append("SOL price rose at least 3 percent across stored observations")
        regime = "strong market"
    else:
        reasons.append("stored SOL path is not a strong or weak extreme")
        regime = "neutral"
    if new_token_count == 0:
        reasons.append("no newly collected tokens in the latest pass")
    return {
        "regime": regime,
        "recommendation": recommendation,
        "sol_return": round(sol_return, 4) if sol_return is not None else None,
        "sol_volatility": round(vol, 4) if vol is not None else None,
        "median_liquidity_usd": median_liquidity_usd,
        "new_token_count": new_token_count,
        "tradeable_token_count": tradeable_token_count,
        "reasons": reasons,
    }
