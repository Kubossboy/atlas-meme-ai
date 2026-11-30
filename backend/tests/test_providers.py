import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from app.collectors.store import reset_session_factory, session_factory, store_market_rows
from app.providers.dexscreener import fetch_pairs_from_response, solana_mints_from_profiles
from app.providers.http import ProviderRequestError, request_json, scrub_execution_fields
from app.providers.jupiter import SOL_MINT, normalize_prices, normalize_quote
from app.providers.solana_rpc import fetch_health

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str):
    return json.loads((FIXTURES / name).read_text())


def test_profiles_keep_only_solana():
    mints = solana_mints_from_profiles(load("dexscreener_profiles.json"))
    assert mints == [SOL_MINT]


def test_pairs_keep_the_deeper_pool_and_do_not_invent_fields():
    rows = fetch_pairs_from_response(load("dexscreener_pairs.json"), {"age": "10"})
    assert len(rows) == 1
    assert rows[0]["price_usd"] == "70.30"
    assert rows[0]["liquidity_usd"] == 17840067.24
    assert rows[0]["quality"] == "live"
    assert rows[0]["provider"] == "dexscreener"


def test_jupiter_price_and_quote_drop_transaction():
    prices = normalize_prices(load("jupiter_price.json"), retrieved_at=datetime.now(timezone.utc))
    assert prices[0]["mint"] == SOL_MINT
    assert prices[0]["quality"] == "live"
    raw = load("jupiter_quote.json")
    scrubbed = scrub_execution_fields(raw)
    assert "transaction" not in scrubbed
    quote = normalize_quote(scrubbed, retrieved_at=datetime.now(timezone.utc))
    assert quote is not None
    assert quote["out_amount"] == "70323"
    assert "transaction" not in quote


def test_request_retries_then_succeeds():
    calls = {"n": 0}

    def send(url, *, headers, params, timeout):
        calls["n"] += 1
        if calls["n"] < 3:
            return httpx.Response(503, json={"error": "busy"})
        return httpx.Response(200, json={"ok": True})

    payload = request_json("dexscreener", "https://example.test", send=send, sleep=lambda _s: None, attempts=3)
    assert payload == {"ok": True}
    assert calls["n"] == 3


def test_request_gives_up_after_timeouts():
    def send(url, *, headers, params, timeout):
        raise httpx.TimeoutException("slow")

    with pytest.raises(ProviderRequestError):
        request_json("jupiter", "https://example.test", send=send, sleep=lambda _s: None, attempts=2)


def test_snapshot_dedup(client):
    reset_session_factory()
    now = datetime.now(timezone.utc)
    row = {
        "provider": "dexscreener",
        "source_id": "pair-1",
        "mint": SOL_MINT,
        "symbol": "SOL",
        "name": "Wrapped SOL",
        "observed_at": now,
        "retrieved_at": now,
        "quality": "live",
        "price_usd": "70.30",
        "liquidity_usd": 10,
    }
    session = session_factory()()
    try:
        assert store_market_rows(session, [row]) == 1
        assert store_market_rows(session, [row]) == 0
        session.commit()
    finally:
        session.close()


def test_logs_redact_api_key_query():
    from app.logging_setup import redact

    leaked = "https://mainnet.example/?api-key=not-a-real-key&limit=1"
    cleaned = redact(leaked)
    assert "not-a-real-key" not in cleaned
    assert "api-key=REDACTED" in cleaned
    health = fetch_health()
    assert health["ok"] is True
    from app.providers.dexscreener import fetch_profiles
    from app.providers.jupiter import fetch_prices

    mints = fetch_profiles()
    assert mints
    prices = fetch_prices([SOL_MINT])
    assert prices
    assert prices[0]["price_usd"]
    assert "transaction" not in prices[0]
