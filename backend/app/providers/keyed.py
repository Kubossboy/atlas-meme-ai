"""Credential-gated adapters. They do not call upstream when the key is absent."""

from datetime import datetime, timezone
from typing import Any

from app.providers.http import request_json

NEEDS_CREDENTIALS = "unavailable — needs credentials"


def missing_credentials(provider_id: str) -> dict:
    return {
        "id": provider_id,
        "status": "unavailable",
        "detail": NEEDS_CREDENTIALS,
    }


def fetch_helius_transactions(address: str, api_key: str, **http_kwargs: Any) -> list[dict]:
    if not api_key:
        raise RuntimeError(NEEDS_CREDENTIALS)
    payload = request_json(
        "helius",
        f"https://api.helius.xyz/v0/addresses/{address}/transactions",
        params={"api-key": api_key, "limit": "5"},
        rate_limit_per_minute=20,
        **http_kwargs,
    )
    if not isinstance(payload, list):
        return []
    now = datetime.now(timezone.utc)
    rows = []
    for item in payload:
        if not isinstance(item, dict) or not item.get("signature"):
            continue
        observed = None
        if isinstance(item.get("timestamp"), int):
            observed = datetime.fromtimestamp(item["timestamp"], tz=timezone.utc)
        rows.append(
            {
                "provider": "helius",
                "address": address,
                "signature": item["signature"],
                "slot": item.get("slot"),
                "tx_type": item.get("type"),
                "observed_at": observed,
                "retrieved_at": now,
                "quality": "live" if observed else "delayed",
                "attribution_status": "uncertain",
            }
        )
    return rows


def fetch_birdeye_price(mint: str, api_key: str, **http_kwargs: Any) -> dict | None:
    if not api_key:
        raise RuntimeError(NEEDS_CREDENTIALS)
    payload = request_json(
        "birdeye",
        "https://public-api.birdeye.so/defi/price",
        params={"address": mint},
        headers={"X-API-KEY": api_key, "x-chain": "solana"},
        rate_limit_per_minute=20,
        **http_kwargs,
    )
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict) or data.get("value") is None:
        return None
    now = datetime.now(timezone.utc)
    return {
        "provider": "birdeye",
        "source_id": f"price:{mint}",
        "mint": mint,
        "symbol": None,
        "name": None,
        "observed_at": now,
        "retrieved_at": now,
        "quality": "live",
        "price_usd": str(data["value"]),
        "liquidity_usd": None,
        "market_cap": None,
        "volume_h24": None,
    }


def fetch_x_posts(query: str, bearer: str, **http_kwargs: Any) -> list[dict]:
    if not bearer:
        raise RuntimeError(NEEDS_CREDENTIALS)
    payload = request_json(
        "x",
        "https://api.x.com/2/tweets/search/recent",
        params={"query": query, "max_results": "10", "tweet.fields": "created_at,author_id"},
        headers={"Authorization": f"Bearer {bearer}"},
        rate_limit_per_minute=10,
        **http_kwargs,
    )
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        return []
    now = datetime.now(timezone.utc)
    rows = []
    for item in data:
        if not isinstance(item, dict) or not item.get("id") or not item.get("text"):
            continue
        published = None
        if isinstance(item.get("created_at"), str):
            published = datetime.fromisoformat(item["created_at"].replace("Z", "+00:00"))
        rows.append(
            {
                "provider": "x",
                "external_id": item["id"],
                "author_id": item.get("author_id") or "unknown",
                "text": item["text"],
                "published_at": published,
                "retrieved_at": now,
                "quality": "live" if published else "delayed",
            }
        )
    return rows
