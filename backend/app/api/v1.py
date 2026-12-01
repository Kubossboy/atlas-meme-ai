from decimal import Decimal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from sqlalchemy.orm.attributes import flag_modified

from app.auth import (
    origin_allowed,
    clear_session_cookie,
    current_user,
    issue_token,
    new_csrf_token,
    password_matches,
    require_csrf,
    require_user,
    safe_equal,
    set_csrf_cookie,
    set_session_cookie,
)
from app.config import get_settings
from app.execution import gateway
from app.health import build_health
from app.logging_setup import get_logger
from app.models import (
    AuditEvent,
    PaperLedgerEntry,
    PaperOrder,
    RiskEvent,
    PaperPosition,
    PaperTrade,
    PortfolioSnapshot,
    ProviderStatus,
    SocialCall,
    SocialPerformance,
    SocialPost,
    SystemLog,
    Token,
    TokenSnapshot,
    TradingSignal,
    TradingStrategy,
    UserSetting,
    Wallet,
    WalletPerformance,
    WalletTransaction,
    MarketEvent,
    SignalEvidence,
)
from app.modules import MODULES
from app.providers.keyed import NEEDS_CREDENTIALS
from app.providers.registry import ADAPTERS, get_adapter
from app.retention import status as retention_status
from app.paper.config import SETTINGS_KEY as PAPER_SETTINGS_KEY
from app.paper.config import PaperConfig
from app.paper.config import load_config as load_paper_config
from app.paper.engine import current_config
from app.paper.ledger import portfolio as paper_portfolio
from app.safety import LiveTradingDisabled, contains_secret_material

router = APIRouter(prefix="/api/v1")
log = get_logger("atlas.api")
UNAVAILABLE = "not implemented/unavailable"
LOGIN_FAIL_PREFIX = "atlas:login_fail:"


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: str | None = None
    side: str | None = None


class StrategyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)


def client_ip(request: Request) -> str:
    if request.client is None:
        return "unknown"
    return request.client.host


def enforce_origin(request: Request) -> None:
    settings = get_settings()
    if not origin_allowed(request.headers.get("origin"), request.headers.get("host"), settings):
        raise HTTPException(status_code=403, detail="origin not allowed")


async def write_audit(
    session: AsyncSession,
    event_type: str,
    actor: str,
    success: bool,
    detail: dict,
) -> None:
    session.add(
        AuditEvent(
            event_type=event_type,
            actor=actor[:128],
            success=success,
            detail=detail,
        )
    )
    session.add(
        SystemLog(
            level="info" if success else "warning",
            event_type=event_type,
            message=event_type,
            detail=detail,
        )
    )
    await session.commit()


async def snapshot(request: Request) -> dict:
    return await build_health(
        request.app.state.session_factory,
        request.app.state.redis,
        get_settings(),
    )


async def count_rows(session: AsyncSession, model: type) -> int:
    total = await session.scalar(select(func.count()).select_from(model))
    return int(total or 0)


def page_body(total: int, page: int, page_size: int) -> dict:
    return {
        "items": [],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "unavailable",
        "detail": UNAVAILABLE,
    }


async def empty_page(request: Request, model: type, page: int, page_size: int) -> dict:
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, model)
    return page_body(total, page, page_size)


def paging(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> tuple[int, int]:
    return page, page_size


@router.get("/auth/csrf")
async def csrf(request: Request) -> JSONResponse:
    token = new_csrf_token()
    response = JSONResponse({"csrf_token": token})
    set_csrf_cookie(response, token, get_settings())
    return response


@router.get("/auth/session")
async def session(request: Request) -> dict:
    username = current_user(request, get_settings())
    if username is None:
        raise HTTPException(status_code=401, detail="authentication required")
    return {"authenticated": True, "username": username}


@router.post("/auth/login")
async def login(request: Request, body: LoginRequest) -> JSONResponse:
    settings = get_settings()
    enforce_origin(request)
    require_csrf(request)
    ip = client_ip(request)
    redis = request.app.state.redis
    fail_key = f"{LOGIN_FAIL_PREFIX}{ip}"
    try:
        existing = await redis.get(fail_key)
    except Exception as exc:
        log.warning("login_rate_limit_unavailable", error=type(exc).__name__)
        raise HTTPException(status_code=503, detail="sign-in is unavailable") from exc
    if existing is not None and int(existing) >= 8:
        raise HTTPException(status_code=429, detail="too many sign-in attempts")

    accepted = safe_equal(body.username, settings.dashboard_username) and password_matches(
        body.password, settings
    )
    factory = request.app.state.session_factory
    if not accepted:
        try:
            count = await redis.incr(fail_key)
            if count == 1:
                await redis.expire(fail_key, 300)
        except Exception:
            log.warning("login_failure_counter_failed")
        async with factory() as session:
            await write_audit(session, "login", body.username, False, {"reason": "rejected"})
        log.info("login_rejected", actor=body.username)
        raise HTTPException(status_code=401, detail="invalid username or password")

    try:
        await redis.delete(fail_key)
    except Exception:
        log.warning("login_counter_clear_failed")
    async with factory() as session:
        await write_audit(session, "login", body.username, True, {})
    token = issue_token(body.username, settings)
    response = JSONResponse({"authenticated": True, "username": body.username})
    set_session_cookie(response, token, settings)
    log.info("login_accepted", actor=body.username)
    return response


@router.post("/auth/logout")
async def logout(request: Request) -> JSONResponse:
    settings = get_settings()
    enforce_origin(request)
    require_csrf(request)
    username = current_user(request, settings) or "anonymous"
    async with request.app.state.session_factory() as session:
        await write_audit(session, "logout", username, True, {})
    response = JSONResponse({"authenticated": False})
    clear_session_cookie(response, settings)
    return response


async def bot_state(session: AsyncSession) -> str:
    row = await session.scalar(select(UserSetting).where(UserSetting.key == "bot_control"))
    if row is None or not isinstance(row.value, dict):
        return "stopped"
    state = row.value.get("state", "stopped")
    if state not in {"stopped", "running", "paused"}:
        return "stopped"
    return str(state)


BOT_ENGINES = {
    "running": "paper entries and exits",
    "paused": "exits only; no new entries",
    "stopped": "marking only; no paper orders",
}


def bot_payload(state: str) -> dict:
    return {
        "state": state,
        "engines": BOT_ENGINES.get(state, BOT_ENGINES["stopped"]),
        "detail": (
            "Collectors and the intelligence job run on the worker. The paper cycle runs "
            "every 60 seconds and reads this flag. Fills are simulated; nothing is signed."
        ),
    }


async def set_bot(request: Request, state: str) -> dict:
    settings = get_settings()
    enforce_origin(request)
    require_csrf(request)
    actor = require_user(request, settings)
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(UserSetting).where(UserSetting.key == "bot_control"))
        if row is None:
            session.add(UserSetting(key="bot_control", value={"state": state}))
        else:
            row.value = {"state": state}
            flag_modified(row, "value")
        await write_audit(session, "bot_control", actor, True, {"state": state})
    log.info("bot_control", actor=actor, state=state)
    return bot_payload(state)


@router.get("/system/status")
async def system_status(request: Request) -> dict:
    username = require_user(request, get_settings())
    modules = [await module.status() for module in MODULES.values()]
    async with request.app.state.session_factory() as session:
        state = await bot_state(session)
        providers = await provider_reports(session)
        collected = await count_rows(session, TokenSnapshot)
        signals = await count_rows(session, TradingSignal)
        wallets = await count_rows(session, WalletPerformance)
        posts = await count_rows(session, SocialPost)
        orders = await count_rows(session, PaperOrder)
        snapshots_count = await count_rows(session, PortfolioSnapshot)
        authorities = await session.scalar(
            select(func.count()).select_from(MarketEvent).where(MarketEvent.event_type == "mint_authorities")
        )
    module_rows = [item.model_dump() for item in modules]
    overrides = {}
    if collected:
        overrides["data_collection"] = f"{collected} snapshots stored"
        overrides["token_discovery"] = f"{collected} snapshots stored"
    if wallets:
        overrides["smart_wallet_intelligence"] = f"{wallets} wallet performance rows"
    if posts:
        overrides["social_intelligence"] = f"{posts} stored posts"
    if authorities:
        overrides["onchain_analytics"] = f"{authorities} mint authority checks"
    if signals:
        overrides["ai_decision"] = f"{signals} scored signals"
        overrides["risk_management"] = f"{signals} signals include a safety breakdown"
    if snapshots_count:
        overrides["paper_execution"] = f"paper ledger active; {orders} simulated orders"
        overrides["portfolio_analytics"] = f"{snapshots_count} portfolio snapshots"
    for item in module_rows:
        if item["id"] in overrides:
            item["status"] = "live"
            item["detail"] = overrides[item["id"]]
    return {
        "username": username,
        "health": await snapshot(request),
        "modules": module_rows,
        "providers": providers,
        "execution": gateway.status(),
        "bot": bot_payload(state),
        "retention": retention_status(),
    }


async def provider_reports(session: AsyncSession) -> list[dict]:
    rows = (await session.scalars(select(ProviderStatus))).all()
    stored = {row.provider_id: row for row in rows}
    reports = []
    for adapter in ADAPTERS.values():
        blocked = adapter.blocked()
        if blocked:
            reports.append(blocked)
            continue
        row = stored.get(adapter.id)
        if row is None:
            reports.append(
                {
                    "id": adapter.id,
                    "kind": adapter.kind,
                    "status": "unavailable",
                    "detail": "not checked yet",
                }
            )
            continue
        reports.append(
            {
                "id": adapter.id,
                "kind": adapter.kind,
                "status": row.status,
                "detail": row.detail,
            }
        )
    return reports


@router.post("/system/start")
async def system_start(request: Request) -> dict:
    return await set_bot(request, "running")


@router.post("/system/pause")
async def system_pause(request: Request) -> dict:
    return await set_bot(request, "paused")


@router.post("/system/stop")
async def system_stop(request: Request) -> dict:
    return await set_bot(request, "stopped")


def _money(value) -> str | None:
    return None if value is None else str(value)


async def ledger_started(session: AsyncSession) -> bool:
    return await session.scalar(select(PaperLedgerEntry.id).limit(1)) is not None


@router.get("/portfolio")
async def portfolio(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        if not await ledger_started(session):
            return {
                "status": "unavailable",
                "detail": "paper ledger has no starting deposit yet; the worker writes it on its first cycle",
                "cash": None,
                "equity": None,
                "open_positions": 0,
                "snapshots": await count_rows(session, PortfolioSnapshot),
            }
        state = await session.run_sync(lambda sync: paper_portfolio(sync))
        snapshots = await count_rows(session, PortfolioSnapshot)
        config = await session.run_sync(lambda sync: current_config(sync))
    body = state.public()
    body.update(
        {
            "status": "ok",
            "detail": "paper ledger; positions marked at the latest stored observation",
            "snapshots": snapshots,
            "limits": config.public(),
        }
    )
    return body


@router.get("/portfolio/history")
async def portfolio_history(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, PortfolioSnapshot)
        rows = (
            await session.scalars(
                select(PortfolioSnapshot)
                .order_by(PortfolioSnapshot.captured_at.desc(), PortfolioSnapshot.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
    return {
        "items": [
            {
                "captured_at": row.captured_at.isoformat() if row.captured_at else None,
                "cash": _money(row.cash),
                "equity": _money(row.equity),
                "positions_value": _money(row.positions_value),
                "realized_pnl": _money(row.realized_pnl),
                "unrealized_pnl": _money(row.unrealized_pnl),
                "fees": _money(row.fees),
                "daily_pnl": _money(row.daily_pnl),
                "drawdown_pct": _money(row.drawdown_pct),
                "open_positions": row.open_positions,
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "portfolio snapshots" if rows else "no portfolio snapshot yet",
    }


@router.get("/tokens")
async def tokens(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, Token)
        snapshots = (
            await session.scalars(select(TokenSnapshot).order_by(TokenSnapshot.retrieved_at.desc()).limit(400))
        ).all()
        token_rows = (await session.scalars(select(Token))).all()
        signal_rows = (
            await session.scalars(select(TradingSignal).order_by(TradingSignal.created_at.desc()).limit(400))
        ).all()
    latest_signals: dict[int, dict] = {}
    for row in signal_rows:
        if row.token_id in latest_signals:
            continue
        scores = row.scores or {}
        safety = None if scores.get("risk_score") is None else round(100 - float(scores["risk_score"]), 2)
        latest_signals[row.token_id] = {
            "action": row.action,
            "score": scores.get("score"),
            "confidence": scores.get("confidence"),
            "safety_score": safety,
            "created_at": row.created_at.isoformat(),
        }
    tokens_by_id = {row.id: row for row in token_rows}
    seen: set[int] = set()
    items = []
    for snap in snapshots:
        if snap.token_id in seen:
            continue
        seen.add(snap.token_id)
        token = tokens_by_id.get(snap.token_id)
        if token is None:
            continue
        payload = snap.payload or {}
        items.append(
            {
                "mint": token.mint,
                "symbol": token.symbol,
                "name": token.name,
                "price_usd": payload.get("price_usd"),
                "liquidity_usd": payload.get("liquidity_usd"),
                "market_cap": payload.get("market_cap"),
                "volume_h24": payload.get("volume_h24"),
                "price_change_24h": payload.get("price_change_24h"),
                "dex": payload.get("dex"),
                "signal": latest_signals.get(token.id),
                "quality": snap.quality_status,
                "provider": snap.source_provider,
                "source_id": snap.source_identifier,
                "observed_at": snap.observed_at.isoformat() if snap.observed_at else None,
                "retrieved_at": snap.retrieved_at.isoformat(),
            }
        )
    start = (page - 1) * page_size
    page_items = items[start : start + page_size]
    return {
        "items": page_items,
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if page_items else "unavailable",
        "detail": "collected token rows" if page_items else UNAVAILABLE,
    }


@router.get("/tokens/{mint}")
async def token_detail(mint: str, request: Request) -> dict:
    require_user(request, get_settings())
    if not mint.isalnum() or not 32 <= len(mint) <= 44:
        raise HTTPException(status_code=422, detail="mint is invalid")
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(Token).where(Token.mint == mint))
        snap = None
        signal = None
        evidence = None
        if row is not None:
            snap = await session.scalar(
                select(TokenSnapshot)
                .where(TokenSnapshot.token_id == row.id)
                .order_by(TokenSnapshot.retrieved_at.desc())
            )
            signal = await session.scalar(
                select(TradingSignal)
                .where(TradingSignal.token_id == row.id)
                .order_by(TradingSignal.created_at.desc())
            )
            if signal is not None:
                evidence = await session.scalar(
                    select(SignalEvidence).where(SignalEvidence.signal_id == signal.id)
                )
    if row is None:
        raise HTTPException(status_code=404, detail="token not found")
    payload = snap.payload if snap else {}
    safety = None
    if signal is not None:
        scores = signal.scores or {}
        safety = {
            "action": signal.action,
            "score": scores.get("score"),
            "risk_score": scores.get("risk_score"),
            "factors": scores.get("factors"),
            "reasons": scores.get("reasons"),
            "evidence": evidence.detail if evidence else None,
        }
    return {
        "mint": row.mint,
        "symbol": row.symbol,
        "name": row.name,
        "price_usd": payload.get("price_usd") if payload else None,
        "liquidity_usd": payload.get("liquidity_usd") if payload else None,
        "quality": snap.quality_status if snap else "unavailable",
        "provider": snap.source_provider if snap else None,
        "observed_at": snap.observed_at.isoformat() if snap and snap.observed_at else None,
        "safety": safety,
        "status": snap.quality_status if snap else "unavailable",
        "detail": "stored observation" if snap else UNAVAILABLE,
    }


@router.get("/wallets")
async def wallets(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, Wallet)
        offset = (page - 1) * page_size
        rows = (
            await session.scalars(
                select(Wallet).order_by(Wallet.created_at.desc()).offset(offset).limit(page_size)
            )
        ).all()
        metrics = {}
        if rows:
            perf_rows = (
                await session.scalars(
                    select(WalletPerformance).where(WalletPerformance.wallet_id.in_([row.id for row in rows]))
                )
            ).all()
            metrics = {row.wallet_id: row.metrics for row in perf_rows}
        tx_count = await count_rows(session, WalletTransaction)
    return {
        "items": [
            {
                "address": row.address,
                "chain": row.chain,
                "classification": row.classification,
                "metrics": metrics.get(row.id),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "transactions": tx_count,
        "status": "ok" if rows else "unavailable",
        "detail": "observed wallets" if rows else "no watchlist configured",
    }


@router.get("/wallets/{address}")
async def wallet_detail(address: str, request: Request) -> dict:
    require_user(request, get_settings())
    if not address.isalnum() or not 32 <= len(address) <= 44:
        raise HTTPException(status_code=422, detail="address is invalid")
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(Wallet).where(Wallet.address == address))
        metrics = None
        if row is not None:
            perf = await session.scalar(select(WalletPerformance).where(WalletPerformance.wallet_id == row.id))
            metrics = perf.metrics if perf else None
    if row is None:
        raise HTTPException(status_code=404, detail="wallet not found")
    return {
        "address": row.address,
        "classification": row.classification,
        "metrics": metrics,
        "status": "ok" if metrics else "unavailable",
        "detail": "stored performance" if metrics else "no performance row yet",
    }


@router.get("/social/feed")
async def social_feed(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, SocialPost)
        rows = (
            await session.scalars(select(SocialPost).order_by(SocialPost.retrieved_at.desc()).limit(page_size))
        ).all()
    return {
        "items": [
            {
                "external_id": row.external_id,
                "text": row.text,
                "published_at": row.published_at.isoformat() if row.published_at else None,
                "retrieved_at": row.retrieved_at.isoformat(),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "stored posts" if rows else NEEDS_CREDENTIALS,
    }


@router.get("/social/calls")
async def social_calls(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, SocialCall)
        rows = (
            await session.scalars(select(SocialCall).order_by(SocialCall.created_at.desc()).limit(page_size))
        ).all()
    return {
        "items": [
            {
                "mint": row.mint,
                "ticker": row.ticker,
                "evidence": row.evidence,
                "called_at": row.called_at.isoformat() if row.called_at else None,
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "stored contract mentions" if rows else NEEDS_CREDENTIALS,
    }


@router.get("/signals")
async def signals(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, TradingSignal)
        offset = (page - 1) * page_size
        rows = (
            await session.scalars(
                select(TradingSignal).order_by(TradingSignal.created_at.desc()).offset(offset).limit(page_size)
            )
        ).all()
        tokens = {}
        evidence = {}
        if rows:
            token_rows = (
                await session.scalars(select(Token).where(Token.id.in_([row.token_id for row in rows])))
            ).all()
            tokens = {row.id: row for row in token_rows}
            evidence_rows = (
                await session.scalars(
                    select(SignalEvidence).where(SignalEvidence.signal_id.in_([row.id for row in rows]))
                )
            ).all()
            evidence = {row.signal_id: row.detail for row in evidence_rows}
    return {
        "items": [
            {
                "id": row.id,
                "mint": tokens[row.token_id].mint if row.token_id in tokens else None,
                "symbol": tokens[row.token_id].symbol if row.token_id in tokens else None,
                "action": row.action,
                "scores": row.scores,
                "evidence": evidence.get(row.id),
                "created_at": row.created_at.isoformat(),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "scored signals" if rows else "no signals scored yet",
    }


async def _mints(session: AsyncSession, token_ids: set[int]) -> dict[int, Token]:
    if not token_ids:
        return {}
    rows = (await session.scalars(select(Token).where(Token.id.in_(token_ids)))).all()
    return {row.id: row for row in rows}


@router.get("/trades")
async def trades(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, PaperTrade)
        rows = (
            await session.execute(
                select(PaperTrade, PaperOrder)
                .join(PaperOrder, PaperOrder.id == PaperTrade.order_id)
                .order_by(PaperTrade.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
        tokens = await _mints(session, {order.token_id for _trade, order in rows})
    items = []
    for trade, order in rows:
        token = tokens.get(order.token_id)
        items.append(
            {
                "id": trade.id,
                "order_id": order.id,
                "position_id": trade.position_id,
                "mint": token.mint if token else None,
                "symbol": token.symbol if token else None,
                "side": trade.side,
                "reason": order.reason,
                "price": _money(trade.price),
                "quantity": _money(trade.quantity),
                "notional_usd": _money(trade.notional_usd),
                "fee_usd": _money(trade.fee),
                "fee_breakdown": trade.fee_breakdown,
                "slippage_usd": _money(trade.slippage_usd),
                "realized_pnl_usd": _money(trade.realized_pnl_usd),
                "executed_at": trade.executed_at.isoformat() if trade.executed_at else None,
            }
        )
    return {
        "items": items,
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if items else "unavailable",
        "detail": "simulated paper fills" if items else "no paper trade yet",
    }


@router.get("/positions")
async def positions(
    request: Request,
    status: str = Query(default="open", pattern="^(open|closed|all)$"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        query = select(PaperPosition)
        count = select(func.count()).select_from(PaperPosition)
        if status != "all":
            query = query.where(PaperPosition.status == status)
            count = count.where(PaperPosition.status == status)
        total = int(await session.scalar(count) or 0)
        rows = (
            await session.scalars(
                query.order_by(PaperPosition.id.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        ).all()
        tokens = await _mints(session, {row.token_id for row in rows})
    items = []
    for row in rows:
        token = tokens.get(row.token_id)
        mark = row.last_price if row.last_price is not None else row.entry_price
        value = row.quantity * mark if mark is not None else None
        items.append(
            {
                "id": row.id,
                "mint": token.mint if token else None,
                "symbol": token.symbol if token else None,
                "status": row.status,
                "quantity": _money(row.quantity),
                "initial_quantity": _money(row.initial_quantity),
                "entry_price": _money(row.entry_price),
                "last_price": _money(row.last_price),
                "last_marked_at": row.last_marked_at.isoformat() if row.last_marked_at else None,
                "market_value_usd": _money(value),
                "cost_basis_usd": _money(row.cost_basis_usd),
                "unrealized_pnl_usd": _money(value - row.cost_basis_usd) if value is not None and row.status == "open" else None,
                "realized_pnl_usd": _money(row.realized_pnl_usd),
                "fees_usd": _money(row.fees_usd),
                "slippage_usd": _money(row.slippage_usd),
                "stop_price": _money(row.stop_price),
                "partial_take_profit_price": _money(row.partial_take_profit_price),
                "take_profit_price": _money(row.take_profit_price),
                "trailing_stop_pct": _money(row.trailing_stop_pct),
                "high_water_price": _money(row.high_water_price),
                "partial_taken": row.partial_taken,
                "exit_reason": row.exit_reason,
                "signal_id": row.signal_id,
                "opened_at": row.opened_at.isoformat() if row.opened_at else None,
                "closed_at": row.closed_at.isoformat() if row.closed_at else None,
            }
        )
    return {
        "items": items,
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if items else "unavailable",
        "detail": f"{status} paper positions" if items else f"no {status} paper position",
    }


@router.get("/paper/orders")
async def paper_orders(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, PaperOrder)
        rows = (
            await session.scalars(
                select(PaperOrder).order_by(PaperOrder.id.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        ).all()
        tokens = await _mints(session, {row.token_id for row in rows})
    return {
        "items": [
            {
                "id": row.id,
                "mint": tokens[row.token_id].mint if row.token_id in tokens else None,
                "symbol": tokens[row.token_id].symbol if row.token_id in tokens else None,
                "side": row.side,
                "reason": row.reason,
                "status": row.status,
                "signal_id": row.signal_id,
                "position_id": row.position_id,
                "requested_notional_usd": _money(row.requested_notional_usd),
                "quantity": _money(row.quantity),
                "filled_quantity": _money(row.filled_quantity),
                "average_price": _money(row.average_price),
                "quote_price": _money(row.quote_price),
                "quote_age_seconds": _money(row.quote_age_seconds),
                "failure_reason": row.failure_reason,
                "created_at": row.created_at.isoformat(),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "simulated paper orders" if rows else "no paper order yet",
    }


@router.get("/risk/events")
async def risk_events(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, RiskEvent)
        rows = (
            await session.scalars(
                select(RiskEvent).order_by(RiskEvent.id.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        ).all()
    return {
        "items": [
            {
                "id": row.id,
                "kind": row.kind,
                "reason": row.reason,
                "signal_id": row.signal_id,
                "token_id": row.token_id,
                "detail": row.detail,
                "created_at": row.created_at.isoformat(),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "risk decisions" if rows else "no risk event yet",
    }


@router.get("/paper/settings")
async def get_paper_settings(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        config = await session.run_sync(lambda sync: current_config(sync))
    return {"settings": config.public(), "defaults": PaperConfig().public()}


@router.put("/paper/settings")
async def put_paper_settings(request: Request) -> dict:
    settings = get_settings()
    actor = require_user(request, settings)
    enforce_origin(request)
    require_csrf(request)
    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=422, detail="body must be JSON") from exc
    if not isinstance(body, dict):
        raise HTTPException(status_code=422, detail="body must be an object")
    if contains_secret_material(body):
        raise HTTPException(status_code=400, detail="secret material is refused")
    async with request.app.state.session_factory() as session:
        row = await session.scalar(select(UserSetting).where(UserSetting.key == PAPER_SETTINGS_KEY))
        merged = dict(row.value) if row is not None and isinstance(row.value, dict) else {}
        merged.update(body)
        if "starting_capital_usd" in body and await ledger_started(session):
            current = load_paper_config(row.value if row is not None else None).starting_capital_usd
            try:
                changed = Decimal(str(body["starting_capital_usd"])) != current
            except Exception:
                changed = True
            if changed:
                raise HTTPException(
                    status_code=409,
                    detail="starting capital is fixed once the ledger has its deposit; the book is never reset",
                )
        try:
            config = PaperConfig(**merged)
        except ValidationError as exc:
            errors = [
                {"field": ".".join(str(part) for part in error["loc"]), "message": error["msg"]}
                for error in exc.errors()
            ]
            raise HTTPException(status_code=422, detail=errors) from exc
        stored_value = config.public()
        if row is None:
            session.add(UserSetting(key=PAPER_SETTINGS_KEY, value=stored_value))
        else:
            row.value = stored_value
            flag_modified(row, "value")
        await write_audit(session, "paper_settings", actor, True, {"changed": sorted(body)})
    log.info("paper_settings_updated", actor=actor, changed=sorted(body))
    return {"settings": stored_value}


@router.get("/analytics/performance")
async def performance(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        wallets = await count_rows(session, WalletPerformance)
        social = await count_rows(session, SocialPerformance)
        regime = await session.scalar(
            select(MarketEvent)
            .where(MarketEvent.event_type == "market_regime")
            .order_by(MarketEvent.retrieved_at.desc())
        )
    payload = regime.payload if regime else None
    return {
        "status": "ok" if payload else "unavailable",
        "detail": "latest stored market regime" if payload else "no market regime stored yet",
        "regime": payload,
        "observed_at": regime.retrieved_at.isoformat() if regime else None,
        "wallet_performance_rows": wallets,
        "social_performance_rows": social,
    }


@router.get("/strategies")
async def strategies(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, TradingStrategy)
        rows = (
            await session.scalars(select(TradingStrategy).order_by(TradingStrategy.created_at.desc()).limit(page_size))
        ).all()
    return {
        "items": [{"id": row.id, "name": row.name, "enabled": row.enabled} for row in rows],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok" if rows else "unavailable",
        "detail": "BUY signals of a disabled strategy are not traded" if rows else "no strategy stored yet",
    }


@router.post("/strategies")
async def create_strategy(body: StrategyCreate, request: Request) -> None:
    require_user(request, get_settings())
    enforce_origin(request)
    require_csrf(request)
    log.info("strategy_create_refused", name=body.name)
    raise HTTPException(status_code=501, detail=f"strategies are {UNAVAILABLE}")


@router.get("/logs")
async def logs(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        total = await count_rows(session, SystemLog)
        rows = (
            await session.scalars(
                select(SystemLog).order_by(SystemLog.created_at.desc()).limit(page_size)
            )
        ).all()
    return {
        "items": [
            {
                "id": row.id,
                "level": row.level,
                "event_type": row.event_type,
                "message": row.message,
                "created_at": row.created_at.isoformat(),
            }
            for row in rows
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "status": "ok",
        "detail": "system log rows currently stored",
    }


@router.get("/providers/status")
async def providers_status(request: Request) -> dict:
    require_user(request, get_settings())
    async with request.app.state.session_factory() as session:
        items = await provider_reports(session)
    live = any(item["status"] == "live" for item in items)
    return {
        "items": items,
        "status": "ok" if live else "unavailable",
        "detail": "latest collector status" if live else "no live provider check yet",
    }


@router.post("/providers/{adapter_id}/fetch")
async def fetch_provider(adapter_id: str, request: Request) -> dict:
    require_user(request, get_settings())
    enforce_origin(request)
    require_csrf(request)
    adapter = get_adapter(adapter_id)
    if adapter is None:
        raise HTTPException(status_code=404, detail="provider not registered")
    blocked = adapter.blocked()
    if blocked:
        raise HTTPException(status_code=503, detail=blocked["detail"])
    import asyncio

    return await asyncio.to_thread(adapter.collect)


@router.post("/execution/orders")
async def submit_order(body: OrderRequest, request: Request) -> None:
    require_user(request, get_settings())
    enforce_origin(request)
    require_csrf(request)
    try:
        gateway.submit_order(symbol=body.symbol, side=body.side)
    except LiveTradingDisabled as exc:
        log.info("live_order_refused")
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.get("/retention")
async def retention(request: Request) -> dict:
    require_user(request, get_settings())
    return retention_status()
