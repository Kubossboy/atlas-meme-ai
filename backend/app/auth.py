import base64
import hashlib
import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request, Response

from app.config import Settings

COOKIE_NAME = "atlas_session"
CSRF_COOKIE = "atlas_csrf"
CSRF_HEADER = "x-csrf-token"


def password_digest(password: str, secret: str) -> str:
    salt = hashlib.sha256(b"atlas-password-v1:" + secret.encode()).digest()
    derived = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return derived.hex()


def password_matches(password: str, settings: Settings) -> bool:
    actual = password_digest(password, settings.session_secret)
    expected = password_digest(settings.dashboard_password, settings.session_secret)
    return safe_equal(actual, expected)


def new_csrf_token() -> str:
    return secrets.token_urlsafe(32)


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


def set_csrf_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=CSRF_COOKIE,
        value=token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        max_age=settings.session_ttl_seconds,
        path="/",
    )


def require_csrf(request: Request) -> None:
    cookie = request.cookies.get(CSRF_COOKIE)
    header = request.headers.get(CSRF_HEADER)
    if not cookie or not header or not safe_equal(cookie, header):
        raise HTTPException(status_code=403, detail="csrf check failed")


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
    )


def origin_allowed(origin: str | None, host: str | None, settings: Settings) -> bool:
    """A browser Origin is allowed when it is configured, or when it is the same
    site the request was sent to (dashboard and API behind one proxy or tunnel).
    A cross-site page cannot forge either header in a browser."""
    if not origin:
        return True
    if origin in settings.cors_origin_list:
        return True
    if not host:
        return False
    from urllib.parse import urlsplit

    parts = urlsplit(origin)
    return parts.scheme in {"http", "https"} and parts.netloc.lower() == host.strip().lower()
