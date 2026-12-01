"""Authenticated WebSocket: system health plus data events.

Every two seconds the socket sends `system.health` and, for each channel, the
rows stored since the previous tick. Cursors start at the newest row when the
socket connects, so a client only receives new events. Rows are read from the
database the worker writes to; the socket never invents an event.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field

from fastapi import WebSocket
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import COOKIE_NAME, origin_allowed, read_token
from app.config import get_settings
from app.health import build_health
from app.logging_setup import get_logger
from app.models import (
    PaperTrade,
    PortfolioSnapshot,
    SocialCall,
    Token,
    TokenSnapshot,
    TradingSignal,
    WalletTransaction,
)

log = get_logger("atlas.ws")

TICK_SECONDS = 2.0
MAX_EVENTS_PER_CHANNEL = 20

CHANNELS = {
    "tokens": TokenSnapshot,
    "wallets": WalletTransaction,
    "social": SocialCall,
    "signals": TradingSignal,
    "paper_trades": PaperTrade,
    "portfolio": PortfolioSnapshot,
}


def _money(value) -> str | None:
    return None if value is None else str(value)


def _iso(value) -> str | None:
    return value.isoformat() if value is not None else None


@dataclass
class Cursors:
    last_ids: dict[str, int] = field(default_factory=dict)


async def start_cursors(session: AsyncSession) -> Cursors:
    cursors = Cursors()
    for channel, model in CHANNELS.items():
        cursors.last_ids[channel] = int(await session.scalar(select(func.coalesce(func.max(model.id), 0))) or 0)
    return cursors


async def _mints(session: AsyncSession, token_ids: set[int]) -> dict[int, Token]:
    if not token_ids:
        return {}
    rows = (await session.scalars(select(Token).where(Token.id.in_(token_ids)))).all()
    return {row.id: row for row in rows}


def _payload(channel: str, row, tokens: dict[int, Token]) -> dict:
    if channel == "tokens":
        token = tokens.get(row.token_id)
        payload = row.payload or {}
        return {
            "mint": token.mint if token else None,
            "symbol": token.symbol if token else None,
            "price_usd": payload.get("price_usd"),
            "liquidity_usd": payload.get("liquidity_usd"),
            "provider": row.source_provider,
            "quality": row.quality_status,
            "observed_at": _iso(row.observed_at or row.retrieved_at),
        }
    if channel == "wallets":
        return {
            "signature": row.signature,
            "attribution_status": row.attribution_status,
            "observed_at": _iso(row.observed_at),
        }
    if channel == "social":
        return {"mint": row.mint, "evidence": row.evidence, "called_at": _iso(row.called_at)}
    if channel == "signals":
        token = tokens.get(row.token_id)
        scores = row.scores or {}
        return {
            "signal_id": row.id,
            "mint": token.mint if token else None,
            "symbol": token.symbol if token else None,
            "action": row.action,
            "score": scores.get("score"),
            "confidence": scores.get("confidence"),
            "created_at": _iso(row.created_at),
        }
    if channel == "paper_trades":
        return {
            "trade_id": row.id,
            "position_id": row.position_id,
            "side": row.side,
            "price": _money(row.price),
            "quantity": _money(row.quantity),
            "notional_usd": _money(row.notional_usd),
            "fee_usd": _money(row.fee),
            "realized_pnl_usd": _money(row.realized_pnl_usd),
            "executed_at": _iso(row.executed_at),
        }
    return {
        "cash": _money(row.cash),
        "equity": _money(row.equity),
        "realized_pnl": _money(row.realized_pnl),
        "unrealized_pnl": _money(row.unrealized_pnl),
        "open_positions": row.open_positions,
        "captured_at": _iso(row.captured_at),
    }


async def collect_events(session: AsyncSession, cursors: Cursors) -> list[dict]:
    """Rows stored after each cursor, oldest first. Advances the cursors."""
    events: list[dict] = []
    for channel, model in CHANNELS.items():
        rows = (
            await session.scalars(
                select(model)
                .where(model.id > cursors.last_ids.get(channel, 0))
                .order_by(model.id)
                .limit(MAX_EVENTS_PER_CHANNEL)
            )
        ).all()
        if not rows:
            continue
        token_ids = {row.token_id for row in rows if getattr(row, "token_id", None) is not None}
        tokens = await _mints(session, token_ids)
        for row in rows:
            events.append({"channel": channel, "status": "event", "id": row.id, "data": _payload(channel, row, tokens)})
        cursors.last_ids[channel] = rows[-1].id
    return events


async def health_socket(websocket: WebSocket) -> None:
    settings = get_settings()
    if not origin_allowed(websocket.headers.get("origin"), websocket.headers.get("host"), settings):
        await websocket.close(code=4403)
        return
    username = read_token(websocket.cookies.get(COOKIE_NAME), settings)
    if username is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    log.info("ws_connected", actor=username)
    factory = websocket.app.state.session_factory
    try:
        async with factory() as session:
            cursors = await start_cursors(session)
        await websocket.send_json({"channel": "subscribed", "channels": ["system.health", *CHANNELS]})
        while True:
            payload = await build_health(factory, websocket.app.state.redis, settings)
            payload["channel"] = "system.health"
            await websocket.send_json(payload)
            async with factory() as session:
                for event in await collect_events(session, cursors):
                    await websocket.send_json(event)
            await asyncio.sleep(TICK_SECONDS)
    except Exception:
        log.info("ws_closed", actor=username)
        return
