from datetime import datetime, timezone

import redis

from app.config import get_settings
from app.health import HEARTBEAT_KEY
from app.safety import assert_safe_environment


def write_heartbeat() -> str:
    assert_safe_environment()
    settings = get_settings()
    if settings.execution_mode != "paper":
        raise RuntimeError("worker refused to run outside paper mode")
    stamp = datetime.now(timezone.utc).isoformat()
    client = redis.Redis.from_url(settings.redis_url)
    client.set(HEARTBEAT_KEY, stamp, ex=settings.worker_stale_seconds * 4)
    return stamp
