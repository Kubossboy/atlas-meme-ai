import base64
import hashlib
import hmac
import time
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request, Response

from app.config import Settings

COOKIE_NAME = "atlas_session"


def safe_equal(left: str, right: str) -> bool:
    left_b = left.encode()
    right_b = right.encode()
    if len(left_b) != len(right_b):
        return False
    return hmac.compare_digest(left_b, right_b)


def issue_token(username: str, settings: Settings, now: datetime | None = None) -> str:
    moment = now or datetime.now(timezone.utc)
    expires = int((moment + timedelta(seconds=settings.session_ttl_seconds)).timestamp())
    payload = f"{username}|{expires}"
    signature = hmac.new(
        settings.session_secret.encode(),
        payload.encode(),
        hashlib.sha256,
    ).hexdigest()
    raw = f"{payload}|{signature}".encode()
    return base64.urlsafe_b64encode(raw).decode()


def read_token(token: str | None, settings: Settings) -> str | None:
    if not token:
        return None
    try:
        raw = base64.urlsafe_b64decode(token.encode()).decode()
        username, expires, signature = raw.split("|")
        payload = f"{username}|{expires}"
        expected = hmac.new(
            settings.session_secret.encode(),
            payload.encode(),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return None
        if int(expires) < int(time.time()):
            return None
        if not safe_equal(username, settings.dashboard_username):
            return None
        return username
    except (ValueError, UnicodeError):
        return None


def current_user(request: Request, settings: Settings) -> str | None:
    return read_token(request.cookies.get(COOKIE_NAME), settings)


def require_user(request: Request, settings: Settings) -> str:
    username = current_user(request, settings)
    if username is None:
        raise HTTPException(status_code=401, detail="authentication required")
    return username


def set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        max_age=settings.session_ttl_seconds,
        path="/",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
    )
