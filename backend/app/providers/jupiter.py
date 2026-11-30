"""Jupiter public price and quote endpoints. Keyless tier is 0.5 requests/second."""

from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, ConfigDict

from app.providers.http import quality_from_age, request_json

PRICE_URL = "https://api.jup.ag/price/v3"
QUOTE_URL = "https://api.jup.ag/swap/v2/order"
SOL_MINT = "So11111111111111111111111111111111111111112"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


class JupiterPrice(BaseModel):
    model_config = ConfigDict(extra="ignore")
    usdPrice: float
    blockId: int | None = None
    decimals: int | None = None
    priceChange24h: float | None = None
    liquidity: float | None = None


def normalize_prices(payload: Any, *, retrieved_at: datetime) -> list[dict]:
    if not isinstance(payload, dict):
        return []
    rows: list[dict] = []
    for mint, item in payload.items():
        if not isinstance(mint, str) or not isinstance(item, dict):
            continue
        try:
            price = JupiterPrice.model_validate(item)
        except ValueError:
            continue
        rows.append(
            {
                "provider": "jupiter",
                "source_id": f"price:{mint}:{price.blockId or 'unknown'}",
                "mint": mint,
                "symbol": "SOL" if mint == SOL_MINT else None,
                "name": "Wrapped SOL" if mint == SOL_MINT else None,
                "observed_at": retrieved_at,
                "retrieved_at": retrieved_at,
                "quality": "live" if price.blockId else quality_from_age(None),
                "price_usd": str(price.usdPrice),
                "liquidity_usd": price.liquidity,
                "market_cap": None,
                "volume_h24": None,
                "block_id": price.blockId,
                # Jupiter v3 returns a fraction. The rest of the app stores percent.
                "price_change_24h": None
                if price.priceChange24h is None
                else price.priceChange24h * 100,
            }
        )
    return rows


def normalize_quote(payload: Any, *, retrieved_at: datetime) -> dict | None:
    if not isinstance(payload, dict):
        return None
    needed = ("inputMint", "outputMint", "inAmount", "outAmount")
    if any(payload.get(key) in (None, "") for key in needed):
        return None
    return {
        "provider": "jupiter",
        "source_id": f"quote:{payload['inputMint']}:{payload['outputMint']}:{payload['inAmount']}",
        "input_mint": payload["inputMint"],
        "output_mint": payload["outputMint"],
        "in_amount": str(payload["inAmount"]),
        "out_amount": str(payload["outAmount"]),
        "price_impact_pct": payload.get("priceImpactPct"),
        "observed_at": retrieved_at,
        "retrieved_at": retrieved_at,
        "quality": quality_from_age(0),
    }


def fetch_prices(mints: list[str], *, api_key: str = "", **http_kwargs: Any) -> list[dict]:
    if not mints:
        return []
    headers = {"x-api-key": api_key} if api_key else None
    payload = request_json(
        "jupiter",
        PRICE_URL,
        params={"ids": ",".join(mints[:50])},
        headers=headers,
        rate_limit_per_minute=20,
        **http_kwargs,
    )
    return normalize_prices(payload, retrieved_at=datetime.now(timezone.utc))


def fetch_sol_quote(*, api_key: str = "", **http_kwargs: Any) -> dict | None:
    headers = {"x-api-key": api_key} if api_key else None
    payload = request_json(
        "jupiter",
        QUOTE_URL,
        params={
            "inputMint": SOL_MINT,
            "outputMint": USDC_MINT,
            "amount": "1000000",
        },
        headers=headers,
        rate_limit_per_minute=20,
        **http_kwargs,
    )
    return normalize_quote(payload, retrieved_at=datetime.now(timezone.utc))
