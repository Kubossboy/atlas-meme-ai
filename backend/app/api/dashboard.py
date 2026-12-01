"""Dashboard controls and analytics added in Phase 5.

Every state change here is server-side, audited, and CSRF-protected. None of
these routes can sign or submit a chain transaction.
"""

from __future__ import annotations

import re
from decimal import Decimal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.api.v1 import enforce_origin, write_audit
from app.auth import require_csrf, require_user
from app.config import get_settings
from app.logging_setup import get_logger
from app.models import (
    PaperLedgerEntry,
    PaperPosition,
    PortfolioSnapshot,
    StrategyVersion,
    TrackedSocialAccount,
    TradingSignal,
    TradingStrategy,
    UserSetting,
)
from app.paper.analytics import performance as paper_performance
from app.paper.engine import close_position

router = APIRouter(prefix="/api/v1")
log = get_logger("atlas.api")

WATCHLIST_KEY = "wallet_watchlist"
BASE58 = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")
HANDLE = re.compile(r"^[A-Za-z0-9_]{1,15}$")


def _guard(request: Request) -> str:
    actor = require_user(request, get_settings())
    enforce_origin(request)
    require_csrf(request)
    return actor


# ------------------------------------------------------------------ positions


@router.post("/paper/positions/{position_id}/close")
async def close_paper_position(position_id: int, request: Request) -> dict:
    actor = _guard(request)
    async with request.app.state.session_factory() as session:
        result = await session.run_sync(lambda sync: close_position(sync, position_id))
        if result.get("action") == "not_found":
            raise HTTPException(status_code=404, detail="position not found")
        await session.commit()
        await write_audit(session, "paper_close_position", actor, True, {"position_id": position_id, **result})
    if result.get("action") == "deferred":
        raise HTTPException(status_code=409, detail=f"cannot close now: {result.get('reason')}")
    if result.get("action") == "exit_rejected":
        raise HTTPException(status_code=409, detail=f"simulated sell rejected: {result.get('reason')}")
    log.info("paper_close_position", actor=actor, position_id=position_id, action=result.get("action"))
    return result


# ------------------------------------------------------------------ analytics


@router.get("/analytics/paper")
async def paper_analytics(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        closed_rows = (
            await session.execute(
                select(PaperPosition, TradingStrategy.name)
                .outerjoin(TradingSignal, TradingSignal.id == PaperPosition.signal_id)
                .outerjoin(StrategyVersion, StrategyVersion.id == TradingSignal.strategy_version_id)
                .outerjoin(TradingStrategy, TradingStrategy.id == StrategyVersion.strategy_id)
                .where(PaperPosition.status == "closed")
                .order_by(PaperPosition.closed_at)
            )
        ).all()
        equity = (
            await session.scalars(
                select(PortfolioSnapshot.equity)
                .where(PortfolioSnapshot.equity.is_not(None))
                .order_by(PortfolioSnapshot.captured_at, PortfolioSnapshot.id)
            )
        ).all()
        deposit = await session.scalar(
            select(PaperLedgerEntry.amount).where(PaperLedgerEntry.entry_type == "deposit").limit(1)
        )
    closed = [
        {
            "realized_pnl": Decimal(position.realized_pnl_usd),
            "strategy": name or "unattributed",
            "exit_reason": position.exit_reason,
        }
        for position, name in closed_rows
    ]
    body = paper_performance(closed, [Decimal(value) for value in equity], Decimal(deposit) if deposit else None)
    body["status"] = "ok" if closed else "unavailable"
    body["detail"] = "closed paper positions" if closed else "no closed paper position yet"
    return body


# ----------------------------------------------------------------- strategies


class StrategyToggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


@router.get("/strategies/{strategy_id}")
async def strategy_detail(strategy_id: int, request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        strategy = await session.get(TradingStrategy, strategy_id)
        if strategy is None:
            raise HTTPException(status_code=404, detail="strategy not found")
        versions = (
            await session.scalars(
                select(StrategyVersion)
                .where(StrategyVersion.strategy_id == strategy_id)
                .order_by(StrategyVersion.version.desc())
            )
        ).all()
    return {
        "id": strategy.id,
        "name": strategy.name,
        "enabled": strategy.enabled,
        "versions": [
            {
                "id": version.id,
                "version": version.version,
                "config": version.config,
                "approved": version.approved,
                "created_at": version.created_at.isoformat(),
            }
            for version in versions
        ],
        "backtesting": "unavailable — no historical pool-state dataset is stored",
    }


@router.patch("/strategies/{strategy_id}")
async def toggle_strategy(strategy_id: int, body: StrategyToggle, request: Request) -> dict:
    actor = _guard(request)
    async with request.app.state.session_factory() as session:
        strategy = await session.get(TradingStrategy, strategy_id)
        if strategy is None:
            raise HTTPException(status_code=404, detail="strategy not found")
        strategy.enabled = body.enabled
        await write_audit(
            session,
            "strategy_toggle",
            actor,
            True,
            {"strategy_id": strategy_id, "name": strategy.name, "enabled": body.enabled},
        )
    log.info("strategy_toggle", actor=actor, strategy_id=strategy_id, enabled=body.enabled)
    return {"id": strategy_id, "name": strategy.name, "enabled": body.enabled}


# ------------------------------------------------------------ wallet watchlist


class Watchlist(BaseModel):
    model_config = ConfigDict(extra="forbid")
    wallets: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("wallets")
    @classmethod
    def addresses(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for value in values:
            item = value.strip()
            if not BASE58.match(item):
                raise ValueError(f"not a Solana address: {item[:48]}")
            if item not in cleaned:
                cleaned.append(item)
        return cleaned


def env_watchlist() -> list[str]:
    return [item.strip() for item in get_settings().watched_wallets.split(",") if item.strip()]


@router.get("/settings/watchlist")
async def get_watchlist(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(UserSetting).where(UserSetting.key == WATCHLIST_KEY))
    stored = list((row.value or {}).get("wallets", [])) if row is not None else []
    return {"wallets": stored, "from_environment": env_watchlist()}


@router.put("/settings/watchlist")
async def put_watchlist(body: Watchlist, request: Request) -> dict:
    actor = _guard(request)
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(UserSetting).where(UserSetting.key == WATCHLIST_KEY))
        value = {"wallets": body.wallets}
        if row is None:
            session.add(UserSetting(key=WATCHLIST_KEY, value=value))
        else:
            row.value = value
            flag_modified(row, "value")
        await write_audit(session, "wallet_watchlist", actor, True, {"count": len(body.wallets)})
    return {"wallets": body.wallets, "from_environment": env_watchlist()}


# --------------------------------------------------------- monitored X accounts


class SocialAccountCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handle: str

    @field_validator("handle")
    @classmethod
    def valid_handle(cls, value: str) -> str:
        handle = value.strip().lstrip("@")
        if not HANDLE.match(handle):
            raise ValueError("an X handle has 1 to 15 letters, digits, or underscores")
        return handle


class SocialAccountToggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


def _account(row: TrackedSocialAccount) -> dict:
    return {
        "id": row.id,
        "platform": row.platform,
        "handle": row.handle,
        "category": row.category,
        "enabled": row.enabled,
        "monitored": row.category == "monitored",
    }


@router.get("/social/accounts")
async def social_accounts(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        rows = (
            await session.scalars(select(TrackedSocialAccount).order_by(TrackedSocialAccount.id.desc()).limit(200))
        ).all()
    return {
        "items": [_account(row) for row in rows],
        "status": "ok" if rows else "unavailable",
        "detail": "monitored handles and observed authors" if rows else "no account stored yet",
        "credentials": "X_BEARER_TOKEN is required before monitored accounts are queried",
    }


@router.post("/social/accounts")
async def add_social_account(body: SocialAccountCreate, request: Request) -> dict:
    actor = _guard(request)
    async with request.app.state.session_factory() as session:
        row = await session.scalar(
            select(TrackedSocialAccount).where(
                TrackedSocialAccount.platform == "x", TrackedSocialAccount.handle == body.handle
            )
        )
        if row is None:
            row = TrackedSocialAccount(platform="x", handle=body.handle, category="monitored", enabled=True)
            session.add(row)
        else:
            row.category = "monitored"
            row.enabled = True
        await session.flush()
        result = _account(row)
        await write_audit(session, "social_account_add", actor, True, {"handle": body.handle})
    return result


@router.patch("/social/accounts/{account_id}")
async def toggle_social_account(account_id: int, body: SocialAccountToggle, request: Request) -> dict:
    actor = _guard(request)
    async with request.app.state.session_factory() as session:
        row = await session.get(TrackedSocialAccount, account_id)
        if row is None:
            raise HTTPException(status_code=404, detail="account not found")
        row.enabled = body.enabled
        result = _account(row)
        await write_audit(
            session, "social_account_toggle", actor, True, {"account_id": account_id, "enabled": body.enabled}
        )
    return result
