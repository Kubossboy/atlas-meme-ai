from datetime import datetime, timezone
from time import perf_counter

from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import __version__
from app.config import Settings

HEARTBEAT_KEY = "atlas:worker:heartbeat"


def _ms(started: float) -> float:
    return round((perf_counter() - started) * 1000, 2)


async def check_database(factory: async_sessionmaker[AsyncSession]) -> dict:
    started = perf_counter()
    try:
        async with factory() as session:
            await session.execute(text("SELECT 1"))
    except Exception:
        return {"status": "down", "detail": "database query failed"}
    return {"status": "ok", "latency_ms": _ms(started)}


async def check_redis(client: Redis) -> dict:
    started = perf_counter()
    try:
        pong = await client.ping()
    except Exception:
        return {"status": "down", "detail": "redis ping failed"}
    if pong is not True:
        return {"status": "down", "detail": "redis ping failed"}
    return {"status": "ok", "latency_ms": _ms(started)}


async def check_worker(client: Redis, settings: Settings) -> dict:
    try:
        raw = await client.get(HEARTBEAT_KEY)
    except Exception:
        return {"status": "unavailable", "detail": "heartbeat could not be read"}
    if not raw:
        return {
            "status": "unavailable",
            "detail": "no worker heartbeat",
            "last_heartbeat": None,
        }
    try:
        seen = datetime.fromisoformat(raw)
    except ValueError:
        return {"status": "unavailable", "detail": "heartbeat is unreadable"}
    if seen.tzinfo is None:
        seen = seen.replace(tzinfo=timezone.utc)
    age = (datetime.now(timezone.utc) - seen).total_seconds()
    status = "ok" if age <= settings.worker_stale_seconds else "stale"
    return {
        "status": status,
        "last_heartbeat": seen.isoformat(),
        "age_seconds": round(age, 2),
    }


async def build_health(
    factory: async_sessionmaker[AsyncSession],
    client: Redis,
    settings: Settings,
) -> dict:
    database = await check_database(factory)
    redis_check = await check_redis(client)
    worker = await check_worker(client, settings)
    if database["status"] != "ok" or redis_check["status"] != "ok":
        status = "down"
    elif worker["status"] != "ok":
        status = "degraded"
    else:
        status = "ok"
    return {
        "service": "atlas-meme-ai",
        "phase": 3,
        "version": __version__,
        "execution_mode": "paper",
        "paper_only": True,
        "live_trading_enabled": False,
        "status": status,
        "checks": {
            "database": database,
            "redis": redis_check,
            "worker": worker,
        },
        "time": datetime.now(timezone.utc).isoformat(),
    }
