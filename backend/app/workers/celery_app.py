from celery import Celery
from celery.signals import worker_ready

from app.collectors.jobs import (
    collect_dexscreener,
    collect_intelligence,
    collect_jupiter,
    collect_keyed,
    collect_solana,
    run_paper_cycle,
    run_retention,
)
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
        "heartbeat": {"task": "atlas.heartbeat", "schedule": 10.0},
        "collect-dexscreener": {"task": "atlas.collect.dexscreener", "schedule": 90.0},
        "collect-jupiter": {"task": "atlas.collect.jupiter", "schedule": 90.0},
        "collect-solana": {"task": "atlas.collect.solana", "schedule": 120.0},
        "collect-keyed": {"task": "atlas.collect.keyed", "schedule": 300.0},
        "collect-intelligence": {"task": "atlas.collect.intelligence", "schedule": 300.0},
        "paper-cycle": {"task": "atlas.paper.cycle", "schedule": 60.0},
        "retention": {"task": "atlas.retention", "schedule": 86400.0},
    },
)


@celery_app.task(name="atlas.heartbeat")
def heartbeat() -> str:
    return write_heartbeat()


@celery_app.task(name="atlas.collect.dexscreener")
def collect_dex_task() -> dict:
    return collect_dexscreener()


@celery_app.task(name="atlas.collect.jupiter")
def collect_jup_task() -> dict:
    return collect_jupiter()


@celery_app.task(name="atlas.collect.solana")
def collect_sol_task() -> dict:
    return collect_solana()


@celery_app.task(name="atlas.collect.keyed")
def collect_keyed_task() -> dict:
    return collect_keyed()


@celery_app.task(name="atlas.collect.intelligence")
def collect_intelligence_task() -> dict:
    return collect_intelligence()


@celery_app.task(name="atlas.paper.cycle")
def paper_cycle_task() -> dict:
    return run_paper_cycle()


@celery_app.task(name="atlas.retention")
def retention_task() -> dict:
    return run_retention()


@worker_ready.connect
def start_collectors(**_kwargs: object) -> None:
    collect_dex_task.delay()
    collect_jup_task.delay()
    collect_sol_task.delay()
    collect_keyed_task.delay()
    collect_intelligence_task.delay()
