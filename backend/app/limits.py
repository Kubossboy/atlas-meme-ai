from fastapi import HTTPException, Request

from app.config import get_settings


async def enforce_rate_limit(request: Request) -> None:
    if request.url.path == "/health" or request.method == "OPTIONS":
        return
    settings = get_settings()
    client = request.app.state.redis
    host = request.client.host if request.client else "unknown"
    key = f"atlas:rate:{host}:{request.url.path}"
    try:
        count = await client.incr(key)
        if count == 1:
            await client.expire(key, 60)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="rate limiter unavailable") from exc
    if count > settings.api_rate_limit_per_minute:
        raise HTTPException(status_code=429, detail="rate limit exceeded")
