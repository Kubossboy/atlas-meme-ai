from celery import Celery

from app.config import get_settings
from app.logging_setup import configure_logging
from app.safety import assert_safe_environment
from app.workers.tasks import write_heartbeat

assert_safe_environment()
settings = get_settings()
configure_logging(settings.log_level)

celery_app = Celery(
    "atlas",
    broker=settings.redis_url,
    backend=settings.redis_url,
)
celery_app.conf.update(
    task_ignore_result=True,
    worker_hijack_root_logger=False,
    beat_schedule={
        "heartbeat": {
            "task": "atlas.heartbeat",
            "schedule": 10.0,
        }
    },
)


@celery_app.task(name="atlas.heartbeat")
def heartbeat() -> str:
    return write_heartbeat()
