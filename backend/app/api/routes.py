import json

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.dashboard import router as dashboard_router
from app.api.v1 import router as v1_router
from app.config import get_settings
from app.health import build_health
from app.logging_setup import get_logger
from app.safety import contains_secret_material

router = APIRouter()
log = get_logger("atlas.api")
router.include_router(v1_router)
router.include_router(dashboard_router)


@router.get("/health")
async def health(request: Request) -> JSONResponse:
    payload = await build_health(
        request.app.state.session_factory,
        request.app.state.redis,
        get_settings(),
    )
    checks = payload["checks"]
    code = 200 if checks["database"]["status"] == "ok" and checks["redis"]["status"] == "ok" else 503
    return JSONResponse(payload, status_code=code)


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
