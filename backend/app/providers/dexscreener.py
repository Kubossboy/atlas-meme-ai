"""DexScreener public API. No key. https://docs.dexscreener.com/api/reference"""

from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.providers.http import header_age, quality_from_age, request_json

PROFILES_URL = "https://api.dexscreener.com/token-profiles/latest/v1"
TOKENS_URL = "https://api.dexscreener.com/tokens/v1/solana/{addresses}"


class DexTokenRef(BaseModel):
    model_config = ConfigDict(extra="ignore")
    address: str
    name: str | None = None
    symbol: str | None = None


class DexPair(BaseModel):
    model_config = ConfigDict(extra="ignore")
    chainId: str
    dexId: str | None = None
    pairAddress: str
    baseToken: DexTokenRef
    priceUsd: str | None = None
    marketCap: float | None = None
    fdv: float | None = None
    liquidity: dict | None = None
    volume: dict | None = None
    priceChange: dict | None = None
    pairCreatedAt: int | None = None


class DexProfile(BaseModel):
    model_config = ConfigDict(extra="ignore")
    chainId: str
    tokenAddress: str = Field(min_length=32, max_length=44)


def solana_mints_from_profiles(payload: Any) -> list[str]:
    if not isinstance(payload, list):
        return []
    mints: list[str] = []
    for item in payload:
        try:
            profile = DexProfile.model_validate(item)
        except ValueError:
            continue
        if profile.chainId != "solana":
            continue
        if profile.tokenAddress not in mints:
            mints.append(profile.tokenAddress)
    return mints


def normalize_pairs(payload: Any, *, retrieved_at: datetime, age_seconds: int | None) -> list[dict]:
    if not isinstance(payload, list):
        return []
    best: dict[str, dict] = {}
    for item in payload:
        try:
            pair = DexPair.model_validate(item)
        except ValueError:
            continue
        if pair.chainId != "solana":
            continue
        mint = pair.baseToken.address
        liquidity = None
        if isinstance(pair.liquidity, dict) and pair.liquidity.get("usd") is not None:
            liquidity = pair.liquidity.get("usd")
        volume = None
        if isinstance(pair.volume, dict):
            volume = pair.volume.get("h24")
        price_change = None
        if isinstance(pair.priceChange, dict):
            price_change = pair.priceChange.get("h24")
        quality = quality_from_age(age_seconds, observation_missing=True)
        row = {
            "provider": "dexscreener",
            "source_id": pair.pairAddress,
            "mint": mint,
            "symbol": pair.baseToken.symbol,
            "name": pair.baseToken.name,
            "observed_at": retrieved_at,
            "retrieved_at": retrieved_at,
            "quality": quality,
            "price_usd": pair.priceUsd,
            "liquidity_usd": liquidity,
            "market_cap": pair.marketCap,
            "volume_h24": volume,
            "price_change_24h": price_change,
            "dex": pair.dexId,
        }
        current = best.get(mint)
        current_liq = current["liquidity_usd"] if current else None
        if current is None or (liquidity or 0) > (current_liq or 0):
            best[mint] = row
    return list(best.values())


def fetch_profiles(**http_kwargs: Any) -> list[str]:
    payload = request_json(
        "dexscreener",
        PROFILES_URL,
        rate_limit_per_minute=30,
        **http_kwargs,
    )
    return solana_mints_from_profiles(payload)


def fetch_pairs(mints: list[str], **http_kwargs: Any) -> tuple[list[dict], int | None]:
    if not mints:
        return [], None
    joined = ",".join(mints[:30])
    sender = http_kwargs.get("send")
    age = None
    if sender is None:
        payload = request_json(
            "dexscreener",
            TOKENS_URL.format(addresses=joined),
            rate_limit_per_minute=30,
            **http_kwargs,
        )
    else:
        response_payload = request_json(
            "dexscreener",
            TOKENS_URL.format(addresses=joined),
            rate_limit_per_minute=30,
            **http_kwargs,
        )
        payload = response_payload
    now = datetime.now(timezone.utc)
    return normalize_pairs(payload, retrieved_at=now, age_seconds=age), age


def fetch_pairs_from_response(payload: Any, headers: dict | None = None) -> list[dict]:
    now = datetime.now(timezone.utc)
    return normalize_pairs(payload, retrieved_at=now, age_seconds=header_age(headers))
