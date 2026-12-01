from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import __version__
from app.api.routes import reject_secret_body, router
from app.config import get_settings
from app.limits import enforce_rate_limit
from app.logging_setup import configure_logging, get_logger
from app.safety import SecretMaterialRefused, assert_safe_environment
from app.ws import health_socket

log = get_logger("atlas")


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        assert_safe_environment()
    except SecretMaterialRefused as exc:
        raise RuntimeError(str(exc)) from exc
    settings = get_settings()
    configure_logging(settings.log_level)
    if settings.execution_mode != "paper":
        raise RuntimeError("ATLAS refuses to start unless execution_mode is paper")
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    app.state.session_factory = async_sessionmaker(engine, expire_on_commit=False)
    app.state.redis = Redis.from_url(settings.redis_url, decode_responses=True)
    log.info(
        "startup",
        version=__version__,
        phase=7,
        execution_mode="paper",
        atlas_env=settings.atlas_env,
    )
    yield
    await app.state.redis.aclose()
    await engine.dispose()
    log.info("shutdown")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="ATLAS MEME AI",
        version=__version__,
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-CSRF-Token"],
    )

    @app.middleware("http")
    async def secret_guard(request: Request, call_next):
        refused = await reject_secret_body(request)
        if refused is not None:
            return refused
        if request.url.path != "/health":
            try:
                await enforce_rate_limit(request)
            except StarletteHTTPException as exc:
                # Exception handlers do not run for middleware; answer directly.
                return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
        return await call_next(request)

    app.include_router(router)
    app.websocket("/ws/health")(health_socket)
    app.websocket("/api/v1/ws")(health_socket)

    @app.exception_handler(SecretMaterialRefused)
    async def secret_handler(_request: Request, _exc: SecretMaterialRefused) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={"detail": "refused: secret material is not accepted"},
        )

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception) -> JSONResponse:
        if isinstance(exc, StarletteHTTPException):
            detail = exc.detail if isinstance(exc.detail, str) else "request failed"
            return JSONResponse(status_code=exc.status_code, content={"detail": detail})
        if isinstance(exc, RequestValidationError):
            return JSONResponse(status_code=422, content={"detail": "validation failed"})
        log.error("unhandled", error=type(exc).__name__, path=request.url.path)
        return JSONResponse(status_code=500, content={"detail": "internal error"})

    return app


app = create_app()
