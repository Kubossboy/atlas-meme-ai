"""WebSocket events: authenticated, health plus new rows per channel."""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.collectors.store import session_factory
from app.config import get_settings
from app.main import app
from app.paper.engine import run_cycle
from app.ws import collect_events, start_cursors
from tests.test_paper import MINT, _buy_signal, _seed_market, _set_state


async def test_collect_events_reports_only_new_rows_per_channel(client):
    async with app.state.session_factory() as session:
        cursors = await start_cursors(session)
        assert await collect_events(session, cursors) == []

    sync = session_factory()()
    try:
        token = _seed_market(sync, at=datetime.now(timezone.utc))
        _buy_signal(sync, token.id)
        _set_state(sync, "running")
        run_cycle(sync)
        sync.commit()
    finally:
        sync.close()

    async with app.state.session_factory() as session:
        events = await collect_events(session, cursors)
        again = await collect_events(session, cursors)
    channels = [event["channel"] for event in events]
    assert {"tokens", "signals", "paper_trades", "portfolio"} <= set(channels)
    signal = next(event for event in events if event["channel"] == "signals")
    assert signal["data"]["mint"] == MINT
    assert signal["data"]["action"] == "BUY"
    trade = next(event for event in events if event["channel"] == "paper_trades")
    assert trade["data"]["side"] == "buy"
    assert float(trade["data"]["fee_usd"]) > 0
    portfolio = next(event for event in events if event["channel"] == "portfolio")
    assert portfolio["data"]["open_positions"] == 1
    assert again == []


def _login(http: TestClient) -> None:
    csrf = http.get("/api/v1/auth/csrf").json()["csrf_token"]
    response = http.post(
        "/api/v1/auth/login",
        headers={"X-CSRF-Token": csrf},
        json={"username": "atlas", "password": "atlas-local-dev"},
    )
    assert response.status_code == 200


def test_socket_requires_a_session_and_pushes_new_signals():
    get_settings.cache_clear()
    with TestClient(app, base_url="http://testserver") as http:
        with pytest.raises(WebSocketDisconnect) as refused:
            with http.websocket_connect("/api/v1/ws") as socket:
                socket.receive_json()
        assert refused.value.code == 4401

        _login(http)
        with http.websocket_connect("/api/v1/ws") as socket:
            first = socket.receive_json()
            assert first["channel"] == "subscribed"
            assert "paper_trades" in first["channels"]
            assert socket.receive_json()["channel"] == "system.health"

            sync = session_factory()()
            try:
                token = _seed_market(sync, mint="9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", at=datetime.now(timezone.utc), source="ws-test")
                signal = _buy_signal(sync, token.id, score=77)
                sync.commit()
                signal_id = signal.id
            finally:
                sync.close()

            seen = None
            for _ in range(12):
                message = socket.receive_json()
                if message.get("channel") == "signals" and message["data"]["signal_id"] == signal_id:
                    seen = message
                    break
            assert seen is not None
            assert seen["data"]["score"] == 77
            assert seen["data"]["mint"] == "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"
    get_settings.cache_clear()
