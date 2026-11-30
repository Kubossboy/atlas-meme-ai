"""Shared HTTP behavior for provider adapters.

Retries, timeouts, and rate limits live here so every adapter uses the same rules.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

import httpx

from app.providers.base import ProviderUnavailable

Send = Callable[..., httpx.Response]
Sleep = Callable[[float], None]


class ProviderRequestError(ProviderUnavailable):
    def __init__(self, provider_id: str, detail: str) -> None:
        super().__init__(provider_id)
        self.detail = detail


def scrub_execution_fields(value: Any) -> Any:
    """Drop anything that could be submitted to the network."""
    blocked = {"transaction", "swaptransaction", "serializedtx", "tx"}
    if isinstance(value, dict):
        return {
            key: scrub_execution_fields(item)
            for key, item in value.items()
            if key.lower() not in blocked
        }
    if isinstance(value, list):
        return [scrub_execution_fields(item) for item in value]
    return value


def _default_send(url: str, *, headers: dict | None, params: dict | None, timeout: float) -> httpx.Response:
    with httpx.Client(timeout=timeout, follow_redirects=True) as client:
        return client.get(url, headers=headers, params=params)


def request_json(
    provider_id: str,
    url: str,
    *,
    headers: dict | None = None,
    params: dict | None = None,
    timeout: float = 10.0,
    attempts: int = 3,
    rate_limit_per_minute: int = 30,
    rate_limit_per_second: int | None = None,
    redis_client: Any | None = None,
    send: Send | None = None,
    sleep: Sleep = time.sleep,
) -> Any:
    if redis_client is not None:
        _enforce_rate_limit(
            redis_client,
            provider_id,
            rate_limit_per_minute,
            sleep,
            per_second=rate_limit_per_second,
        )
    sender = send or _default_send
    last_detail = "request failed"
    for attempt in range(attempts):
        try:
            response = sender(url, headers=headers, params=params, timeout=timeout)
        except httpx.TimeoutException:
            last_detail = "timeout"
            sleep(min(4.0, 0.4 * (2**attempt)))
            continue
        except httpx.HTTPError as exc:
            last_detail = type(exc).__name__
            sleep(min(4.0, 0.4 * (2**attempt)))
            continue
        if response.status_code == 429 or response.status_code >= 500:
            last_detail = f"http {response.status_code}"
            retry_after = response.headers.get("retry-after")
            if retry_after and retry_after.isdigit():
                sleep(min(8.0, float(retry_after)))
            else:
                sleep(min(4.0, 0.4 * (2**attempt)))
            continue
        if response.status_code >= 400:
            raise ProviderRequestError(provider_id, f"http {response.status_code}")
        try:
            return scrub_execution_fields(response.json())
        except ValueError as exc:
            raise ProviderRequestError(provider_id, "invalid json") from exc
    raise ProviderRequestError(provider_id, last_detail)


def _enforce_rate_limit(
    redis_client: Any,
    provider_id: str,
    limit: int,
    sleep: Sleep,
    per_second: int | None = None,
) -> None:
    if per_second:
        second_key = f"atlas:provider-rate:{provider_id}:s:{int(time.time())}"
        second_count = int(redis_client.incr(second_key))
        if second_count == 1:
            redis_client.expire(second_key, 2)
        if second_count > per_second:
            sleep(1.0)
            raise ProviderRequestError(provider_id, "local rate limit")
    bucket = int(time.time()) // 60
    key = f"atlas:provider-rate:{provider_id}:{bucket}"
    count = int(redis_client.incr(key))
    if count == 1:
        redis_client.expire(key, 70)
    if count > limit:
        sleep(1.0)
        raise ProviderRequestError(provider_id, "local rate limit")


def quality_from_age(age_seconds: int | None, *, observation_missing: bool = False) -> str:
    age = 0 if age_seconds is None else age_seconds
    if age <= 45:
        return "live"
    if age <= 300:
        return "delayed"
    return "stale"


def header_age(headers: dict | None) -> int | None:
    if not headers:
        return None
    raw = headers.get("age") or headers.get("Age")
    if raw and str(raw).isdigit():
        return int(raw)
    return None
