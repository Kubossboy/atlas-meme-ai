"""Public Solana JSON-RPC. Reads account and signature history only."""

from datetime import datetime, timezone
from typing import Any

from app.providers.http import request_json

DEFAULT_RPC = "https://api.mainnet-beta.solana.com"


def _rpc(url: str, method: str, params: list, **http_kwargs: Any) -> Any:
    def send(target: str, *, headers: dict | None, params: dict | None, timeout: float):
        import httpx

        body = http_kwargs.pop("_body", None)
        sender = http_kwargs.get("send")
        if sender is not None:
            return sender(target, headers=headers, params=params, timeout=timeout, json=body)
        with httpx.Client(timeout=timeout) as client:
            return client.post(target, json=body)

    # JSON-RPC POST. This module only calls read methods.
    import httpx

    sender = http_kwargs.get("send")
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    timeout = http_kwargs.get("timeout", 10.0)
    attempts = http_kwargs.get("attempts", 3)
    sleep = http_kwargs.get("sleep")
    last = "rpc failed"
    import time

    sleeper = sleep or time.sleep
    for attempt in range(attempts):
        try:
            if sender is not None:
                response = sender(url, headers=None, params=None, timeout=timeout, json=body)
            else:
                with httpx.Client(timeout=timeout) as client:
                    response = client.post(url, json=body)
        except httpx.TimeoutException:
            last = "timeout"
            sleeper(min(4.0, 0.4 * (2**attempt)))
            continue
        except httpx.HTTPError as exc:
            last = type(exc).__name__
            sleeper(min(4.0, 0.4 * (2**attempt)))
            continue
        if response.status_code == 429 or response.status_code >= 500:
            last = f"http {response.status_code}"
            sleeper(min(4.0, 0.4 * (2**attempt)))
            continue
        if response.status_code >= 400:
            raise RuntimeError(f"solana rpc http {response.status_code}")
        payload = response.json()
        if "error" in payload:
            raise RuntimeError(str(payload["error"].get("message", "rpc error")))
        return payload.get("result")
    raise RuntimeError(last)


def fetch_health(url: str = DEFAULT_RPC, **http_kwargs: Any) -> dict:
    result = _rpc(url, "getHealth", [], **http_kwargs)
    now = datetime.now(timezone.utc)
    return {
        "provider": "solana_rpc",
        "source_id": "getHealth",
        "ok": result == "ok",
        "result": result,
        "observed_at": now,
        "retrieved_at": now,
        "quality": "live" if result == "ok" else "unavailable",
    }


def fetch_signatures(address: str, url: str = DEFAULT_RPC, **http_kwargs: Any) -> list[dict]:
    result = _rpc(url, "getSignaturesForAddress", [address, {"limit": 5}], **http_kwargs)
    if not isinstance(result, list):
        return []
    rows = []
    now = datetime.now(timezone.utc)
    for item in result:
        if not isinstance(item, dict) or not item.get("signature"):
            continue
        observed = None
        if isinstance(item.get("blockTime"), int):
            observed = datetime.fromtimestamp(item["blockTime"], tz=timezone.utc)
        rows.append(
            {
                "provider": "solana_rpc",
                "address": address,
                "signature": item["signature"],
                "slot": item.get("slot"),
                "err": item.get("err"),
                "observed_at": observed,
                "retrieved_at": now,
                "quality": "live" if observed else "delayed",
                "attribution_status": "uncertain",
            }
        )
    return rows
