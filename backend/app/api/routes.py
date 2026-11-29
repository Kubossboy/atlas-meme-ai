import json

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import (
    clear_session_cookie,
    current_user,
    issue_token,
    require_user,
    safe_equal,
    set_session_cookie,
)
from app.config import Settings, get_settings
from app.execution import gateway
from app.health import build_health
from app.logging_setup import get_logger
from app.models import AuditEvent
from app.modules import MODULES
from app.providers import ADAPTERS, ProviderUnavailable, get_adapter
from app.safety import LiveTradingDisabled, contains_secret_material

router = APIRouter()
log = get_logger("atlas.api")
LOGIN_FAIL_PREFIX = "atlas:login_fail:"


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: str | None = None
    side: str | None = None


def client_ip(request: Request) -> str:
    if request.client is None:
        return "unknown"
    return request.client.host


def enforce_origin(request: Request, settings: Settings) -> None:
    origin = request.headers.get("origin")
    if origin and origin not in settings.cors_origin_list:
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
    await session.commit()


async def snapshot(request: Request) -> dict:
    return await build_health(
        request.app.state.session_factory,
        request.app.state.redis,
        get_settings(),
    )


@router.get("/health")
async def health(request: Request) -> JSONResponse:
    payload = await snapshot(request)
    checks = payload["checks"]
    code = 200 if checks["database"]["status"] == "ok" and checks["redis"]["status"] == "ok" else 503
    return JSONResponse(payload, status_code=code)


@router.get("/api/auth/session")
async def session(request: Request) -> dict:
    settings = get_settings()
    username = current_user(request, settings)
    if username is None:
        raise HTTPException(status_code=401, detail="authentication required")
    return {"authenticated": True, "username": username}


@router.post("/api/auth/login")
async def login(request: Request, body: LoginRequest) -> JSONResponse:
    settings = get_settings()
    enforce_origin(request, settings)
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

    username_ok = safe_equal(body.username, settings.dashboard_username)
    password_ok = safe_equal(body.password, settings.dashboard_password)
    factory = request.app.state.session_factory
    if not (username_ok and password_ok):
        try:
            count = await redis.incr(fail_key)
            if count == 1:
                await redis.expire(fail_key, 300)
        except Exception:
            log.warning("login_failure_counter_failed")
        async with factory() as session:
            await write_audit(
                session,
                "login",
                body.username,
                False,
                {"reason": "rejected"},
            )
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


@router.post("/api/auth/logout")
async def logout(request: Request) -> JSONResponse:
    settings = get_settings()
    enforce_origin(request, settings)
    username = current_user(request, settings) or "anonymous"
    async with request.app.state.session_factory() as session:
        await write_audit(session, "logout", username, True, {})
    response = JSONResponse({"authenticated": False})
    clear_session_cookie(response, settings)
    return response


@router.get("/api/overview")
async def overview(request: Request) -> dict:
    settings = get_settings()
    username = require_user(request, settings)
    providers = [await adapter.status() for adapter in ADAPTERS.values()]
    modules = [await module.status() for module in MODULES.values()]
    return {
        "username": username,
        "health": await snapshot(request),
        "providers": [item.model_dump() for item in providers],
        "modules": [item.model_dump() for item in modules],
        "execution": gateway.status(),
    }


@router.post("/api/providers/{adapter_id}/fetch")
async def fetch_provider(adapter_id: str, request: Request) -> None:
    settings = get_settings()
    require_user(request, settings)
    enforce_origin(request, settings)
    adapter = get_adapter(adapter_id)
    if adapter is None:
        raise HTTPException(status_code=404, detail="provider not registered")
    try:
        await adapter.fetch({})
    except ProviderUnavailable as exc:
        raise HTTPException(
            status_code=501,
            detail=f"{exc.provider_id} is not implemented/unavailable",
        ) from exc


@router.post("/api/execution/orders")
async def submit_order(body: OrderRequest, request: Request) -> None:
    settings = get_settings()
    require_user(request, settings)
    enforce_origin(request, settings)
    try:
        gateway.submit_order(symbol=body.symbol, side=body.side)
    except LiveTradingDisabled as exc:
        log.info("live_order_refused")
        raise HTTPException(status_code=403, detail=str(exc)) from exc


async def reject_secret_body(request: Request) -> JSONResponse | None:
    if request.method not in {"POST", "PUT", "PATCH"}:
        return None
    body = await request.body()
    if not body:
        return None
    try:
        payload = json.loads(body)
    except json.JSONDecodeError:
        return None
    if contains_secret_material(payload):
        log.info("secret_material_refused")
        return JSONResponse(
            status_code=400,
            content={"detail": "refused: secret material is not accepted"},
        )
    return None
