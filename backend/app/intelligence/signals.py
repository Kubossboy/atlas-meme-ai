"""Deterministic signal scores. Missing factors are omitted, not treated as zero."""

from __future__ import annotations

WEIGHTS = {
    "smart_wallet": 0.25,
    "social": 0.20,
    "onchain_momentum": 0.20,
    "token_safety": 0.20,
    "market": 0.15,
}


def score_signal(factors: dict, *, market_recommendation: str, extreme_expansion: bool, open_position: bool = False) -> dict:
    available = []
    missing = []
    weighted = 0.0
    weight_sum = 0.0
    breakdown = []
    for name, weight in WEIGHTS.items():
        factor = factors.get(name) or {}
        score = factor.get("score")
        if score is None:
            missing.append(name)
            breakdown.append({"factor": name, "weight": weight, "score": None, "used": False, "note": factor.get("note") or "unavailable"})
            continue
        available.append(name)
        weighted += float(score) * weight
        weight_sum += weight
        breakdown.append({"factor": name, "weight": weight, "score": round(float(score), 2), "used": True, "note": factor.get("note") or ""})
    total = round(weighted / weight_sum, 2) if weight_sum else None
    confidence = round(weight_sum, 4)
    safety = factors.get("token_safety", {}).get("score")
    risk = None if safety is None else round(100 - float(safety), 2)
    independent = len(available)
    action = "WAIT"
    reasons = []
    if total is None:
        action = "WAIT"
        reasons.append("no factor had data")
    elif market_recommendation == "NO TRADE":
        action = "WAIT"
        reasons.append("market regime recommends no trade")
    elif extreme_expansion:
        action = "WAIT"
        reasons.append("anti-FOMO: price already expanded")
    elif safety is not None and safety < 40:
        action = "AVOID"
        reasons.append("token safety score is below 40")
    elif independent < 3 or confidence < 0.6:
        action = "WAIT"
        reasons.append("fewer than three independent factors or confidence below 0.6")
    elif total >= 70 and safety is not None and safety >= 55:
        action = "BUY"
        reasons.append("score, safety, and independent factors cleared the buy rule")
    elif total < 35:
        action = "AVOID"
        reasons.append("combined score is below 35")
    else:
        reasons.append("score is not strong enough to buy")
    if open_position and action == "WAIT" and total is not None and total >= 60:
        action = "HOLD"
        reasons.append("an open paper position exists and the score remains acceptable")
    if open_position and safety is not None and safety < 40:
        action = "SELL"
        reasons.append("an open paper position exists and safety failed")
    return {
        "strategy_version": "multi-signal-v1",
        "weights": WEIGHTS,
        "score": total,
        "confidence": confidence,
        "risk_score": risk,
        "action": action,
        "factors": breakdown,
        "missing_factors": missing,
        "reasons": reasons,
        "market_recommendation": market_recommendation,
        "extreme_expansion": extreme_expansion,
    }
