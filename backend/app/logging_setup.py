import logging
import os
import re
import sys

import structlog

_QUERY_SECRET = re.compile(
    r"(?i)(api-key=|api_key=|x-api-key['\"]?\s*[:=]\s*['\"]?)[^&\s'\"\\]+"
)


def redact(value: str) -> str:
    """Remove provider credentials from log text, including Helius ?api-key= URLs."""
    cleaned = _QUERY_SECRET.sub(lambda match: match.group(1) + "REDACTED", value)
    for env_name in ("HELIUS_API_KEY", "BIRDEYE_API_KEY", "X_BEARER_TOKEN", "JUPITER_API_KEY"):
        secret = os.environ.get(env_name, "")
        if secret:
            cleaned = cleaned.replace(secret, "REDACTED")
    return cleaned


def _redact_processor(_logger, _method, event_dict):
    for key, value in list(event_dict.items()):
        if isinstance(value, str):
            event_dict[key] = redact(value)
    return event_dict


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact(record.msg)
        if record.args:
            record.args = tuple(redact(item) if isinstance(item, str) else item for item in record.args)
        if record.exc_info and record.exc_info[1] is not None:
            error = record.exc_info[1]
            if error.args:
                error.args = tuple(redact(item) if isinstance(item, str) else item for item in error.args)
        return True


def configure_logging(level: str) -> None:
    logging.basicConfig(
        format="%(message)s",
        stream=sys.stdout,
        level=getattr(logging, level.upper(), logging.INFO),
    )
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            _redact_processor,
            structlog.processors.JSONRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(
            getattr(logging, level.upper(), logging.INFO)
        ),
        logger_factory=structlog.PrintLoggerFactory(),
        cache_logger_on_first_use=False,
    )
    redactor = RedactingFilter()
    logging.getLogger().addFilter(redactor)
    for name in ("httpx", "httpcore", "celery"):
        logging.getLogger(name).addFilter(redactor)
        logging.getLogger(name).setLevel(logging.WARNING)


def get_logger(name: str) -> structlog.stdlib.BoundLogger:
    return structlog.get_logger(name)
