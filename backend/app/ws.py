import asyncio

from fastapi import WebSocket

from app.auth import COOKIE_NAME, read_token
from app.config import get_settings
from app.health import build_health
from app.logging_setup import get_logger

log = get_logger("atlas.ws")

UNAVAILABLE_CHANNELS = (
    "tokens",
    "wallets",
    "social",
    "signals",
    "paper_trades",
    "portfolio",
)


async def health_socket(websocket: WebSocket) -> None:
    settings = get_settings()
    origin = websocket.headers.get("origin")
    if origin and origin not in settings.cors_origin_list:
        await websocket.close(code=4403)
        return
    username = read_token(websocket.cookies.get(COOKIE_NAME), settings)
    if username is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    log.info("ws_connected", actor=username)
    try:
        for channel in UNAVAILABLE_CHANNELS:
            await websocket.send_json(
                {
                    "channel": channel,
                    "status": "unavailable",
                    "detail": "not implemented/unavailable",
                }
            )
        while True:
            payload = await build_health(
                websocket.app.state.session_factory,
                websocket.app.state.redis,
                settings,
            )
            payload["channel"] = "system.health"
            await websocket.send_json(payload)
            await asyncio.sleep(2)
    except Exception:
        log.info("ws_closed", actor=username)
        return
