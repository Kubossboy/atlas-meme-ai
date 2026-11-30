"""Token safety from confirmed chain facts and separate risk indicators."""

from __future__ import annotations


def assess_token(facts: dict) -> dict:
    confirmed: list[str] = []
    indicators: list[str] = []
    unknown: list[str] = []
    score = 70.0

    mint_auth = facts.get("mint_authority_active")
    freeze_auth = facts.get("freeze_authority_active")
    if mint_auth is True:
        confirmed.append("mint authority is active")
        score -= 25
    elif mint_auth is False:
        confirmed.append("mint authority is revoked")
    else:
        unknown.append("mint authority")
        score -= 8

    if freeze_auth is True:
        confirmed.append("freeze authority is active")
        score -= 30
    elif freeze_auth is False:
        confirmed.append("freeze authority is revoked")
    else:
        unknown.append("freeze authority")
        score -= 8

    liquidity = facts.get("liquidity_usd")
    if liquidity is None:
        unknown.append("liquidity")
        score -= 10
    elif liquidity < 5_000:
        indicators.append("low liquidity")
        score -= 20
    elif liquidity < 25_000:
        indicators.append("modest liquidity")
        score -= 8

    change = facts.get("liquidity_change_pct")
    if isinstance(change, (int, float)) and change <= -0.5:
        indicators.append("liquidity fell by at least half")
        score -= 15

    holders = facts.get("holder_top10_pct")
    if holders is None:
        unknown.append("holder concentration")
    elif holders >= 0.8:
        indicators.append("top holders control at least 80 percent")
        score -= 15

    expansion = facts.get("price_change_24h")
    extreme = isinstance(expansion, (int, float)) and expansion >= 100
    if extreme:
        indicators.append("price already expanded at least 100 percent in 24h")
        score -= 10

    score = round(max(0.0, min(score, 85.0 if unknown else 100.0)), 2)
    if unknown:
        quality = "partial" if confirmed or indicators or liquidity is not None else "insufficient"
    else:
        quality = "complete"
    return {
        "safety_score": score,
        "risk_score": round(100 - score, 2),
        "confirmed_facts": confirmed,
        "risk_indicators": indicators,
        "unknown": unknown,
        "data_quality": quality,
        "extreme_expansion": extreme,
        "safe_claim": False,
    }
