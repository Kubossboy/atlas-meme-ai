"""Collector jobs. They persist provider observations and never invent rows."""

from app.collectors.store import (
    log_collect,
    record_provider,
    session_factory,
    store_market_rows,
    store_posts,
    store_quote,
    store_wallet_events,
)
from app.config import get_settings
from app.providers.dexscreener import fetch_pairs, fetch_profiles
from app.providers.http import ProviderRequestError
from app.providers.jupiter import SOL_MINT, fetch_prices, fetch_sol_quote
from app.logging_setup import redact
from app.providers.keyed import (
    NEEDS_CREDENTIALS,
    fetch_birdeye_price,
    fetch_helius_health,
    fetch_x_posts,
)
from app.providers.solana_rpc import fetch_health, fetch_signatures


def _watched(session=None) -> list[str]:
    """Wallets from WATCHED_WALLETS plus the dashboard watchlist (user_settings)."""
    raw = get_settings().watched_wallets
    wallets = [item.strip() for item in raw.split(",") if item.strip()]
    if session is not None:
        from sqlalchemy import select

        from app.models import UserSetting

        row = session.scalar(select(UserSetting).where(UserSetting.key == "wallet_watchlist"))
        for item in (row.value or {}).get("wallets", []) if row is not None else []:
            if isinstance(item, str) and item not in wallets:
                wallets.append(item)
    return wallets


def _x_query(session, default: str) -> str:
    """Search monitored handles when the dashboard lists any, else the configured query."""
    from sqlalchemy import select

    from app.models import TrackedSocialAccount

    handles = session.scalars(
        select(TrackedSocialAccount.handle).where(
            TrackedSocialAccount.platform == "x",
            TrackedSocialAccount.category == "monitored",
            TrackedSocialAccount.enabled.is_(True),
        )
    ).all()
    if not handles:
        return default
    return " OR ".join(f"from:{handle}" for handle in handles[:20])


def collect_dexscreener(**http_kwargs) -> dict:
    session = session_factory()()
    try:
        mints = fetch_profiles(**http_kwargs)
        rows, _age = fetch_pairs(mints, **http_kwargs)
        written = store_market_rows(session, rows)
        record_provider(session, "dexscreener", "live", f"stored {written} token snapshots")
        log_collect(session, "dexscreener", "dexscreener collect", {"written": written, "mints": len(mints)})
        session.commit()
        return {"written": written, "mints": len(mints)}
    except ProviderRequestError as exc:
        record_provider(session, "dexscreener", "unavailable", exc.detail)
        session.commit()
        return {"written": 0, "error": exc.detail}
    finally:
        session.close()


def collect_jupiter(**http_kwargs) -> dict:
    settings = get_settings()
    session = session_factory()()
    try:
        prices = fetch_prices([SOL_MINT], api_key=settings.jupiter_api_key, **http_kwargs)
        written = store_market_rows(session, prices)
        quote = None
        try:
            quote = fetch_sol_quote(api_key=settings.jupiter_api_key, **http_kwargs)
        except ProviderRequestError:
            quote = None
        if quote:
            store_quote(session, quote)
        record_provider(session, "jupiter", "live", f"stored {written} prices")
        log_collect(session, "jupiter", "jupiter collect", {"written": written, "quote": bool(quote)})
        session.commit()
        return {"written": written, "quote": bool(quote)}
    except ProviderRequestError as exc:
        record_provider(session, "jupiter", "unavailable", exc.detail)
        session.commit()
        return {"written": 0, "error": exc.detail}
    finally:
        session.close()


def collect_solana(**http_kwargs) -> dict:
    settings = get_settings()
    session = session_factory()()
    try:
        health = fetch_health(settings.solana_rpc_url, **http_kwargs)
        signatures = 0
        watched = _watched(session)
        for address in watched:
            signatures += store_wallet_events(
                session,
                fetch_signatures(address, settings.solana_rpc_url, **http_kwargs),
            )
        detail = "rpc healthy" if health["ok"] else f"rpc result {health['result']}"
        if not watched:
            detail = f"{detail}; no watchlist configured"
        record_provider(session, "solana_rpc", "live" if health["ok"] else "unavailable", detail)
        log_collect(session, "solana_rpc", "solana collect", {"signatures": signatures})
        session.commit()
        return {"ok": health["ok"], "signatures": signatures}
    except Exception as exc:
        record_provider(session, "solana_rpc", "unavailable", type(exc).__name__)
        session.commit()
        return {"ok": False, "error": type(exc).__name__}
    finally:
        session.close()


def collect_helius_only(**http_kwargs) -> dict:
    settings = get_settings()
    session = session_factory()()
    try:
        if not settings.helius_api_key:
            record_provider(session, "helius", "unavailable", NEEDS_CREDENTIALS)
            session.commit()
            return {"detail": NEEDS_CREDENTIALS}
        health = fetch_helius_health(settings.helius_api_key, **http_kwargs)
        if not health["ok"]:
            record_provider(session, "helius", "unavailable", "getHealth returned unhealthy")
            session.commit()
            return {"ok": False}
        detail = "getHealth ok"
        if _watched(session):
            detail = "getHealth ok; wallet history stays on the public RPC to avoid enhanced-transaction credits"
        record_provider(session, "helius", "live", detail)
        log_collect(session, "helius", "helius getHealth", {"ok": True})
        session.commit()
        return {"ok": True}
    except Exception as exc:
        session.rollback()
        record_provider(session, "helius", "unavailable", redact(str(exc))[:200] or type(exc).__name__)
        session.commit()
        return {"error": type(exc).__name__}
    finally:
        session.close()


def collect_birdeye_only(**http_kwargs) -> dict:
    settings = get_settings()
    session = session_factory()()
    try:
        if not settings.birdeye_api_key:
            record_provider(session, "birdeye", "unavailable", NEEDS_CREDENTIALS)
            session.commit()
            return {"detail": NEEDS_CREDENTIALS}
        price = fetch_birdeye_price(SOL_MINT, settings.birdeye_api_key, **http_kwargs)
        written = store_market_rows(session, [price] if price else [])
        record_provider(session, "birdeye", "live" if written else "unavailable", f"stored {written}")
        session.commit()
        return {"written": written}
    except Exception as exc:
        session.rollback()
        record_provider(session, "birdeye", "unavailable", type(exc).__name__)
        session.commit()
        return {"error": type(exc).__name__}
    finally:
        session.close()


def collect_x_only(**http_kwargs) -> dict:
    settings = get_settings()
    session = session_factory()()
    try:
        if not settings.x_bearer_token:
            record_provider(session, "x", "unavailable", NEEDS_CREDENTIALS)
            session.commit()
            return {"detail": NEEDS_CREDENTIALS}
        posts = fetch_x_posts(_x_query(session, settings.x_search_query or "solana"), settings.x_bearer_token, **http_kwargs)
        written = store_posts(session, posts)
        record_provider(session, "x", "live", f"stored {written} posts")
        session.commit()
        return {"written": written}
    except Exception as exc:
        session.rollback()
        record_provider(session, "x", "unavailable", type(exc).__name__)
        session.commit()
        return {"error": type(exc).__name__}
    finally:
        session.close()


def collect_keyed(**http_kwargs) -> dict:
    return {
        "helius": collect_helius_only(**http_kwargs),
        "birdeye": collect_birdeye_only(**http_kwargs),
        "x": collect_x_only(**http_kwargs),
    }


def collect_intelligence(**http_kwargs) -> dict:
    """Score stored observations. Public RPC only. Does not place paper trades."""
    from app.intelligence.run import enrich_chain_facts, refresh_wallet_performance, score_stored_tokens

    settings = get_settings()
    session = session_factory()()
    try:
        chain = enrich_chain_facts(session, settings.solana_rpc_url, **http_kwargs)
        wallets = refresh_wallet_performance(session)
        scored = score_stored_tokens(session)
        log_collect(session, "intelligence", "intelligence pass", {**chain, "wallets": wallets, **scored})
        session.commit()
        return {**chain, "wallets": wallets, **scored}
    except Exception as exc:
        session.rollback()
        log_collect(session, "intelligence", "intelligence failed", {"error": type(exc).__name__})
        session.commit()
        return {"error": type(exc).__name__}
    finally:
        session.close()



def run_paper_cycle() -> dict:
    """Mark, exit, and enter paper positions. Simulated fills only."""
    from app.paper.engine import run_cycle

    session = session_factory()()
    try:
        result = run_cycle(session)
        session.commit()
        return result
    except Exception as exc:
        session.rollback()
        log_collect(session, "paper", "paper cycle failed", {"error": type(exc).__name__})
        session.commit()
        return {"error": type(exc).__name__}
    finally:
        session.close()


def run_retention() -> dict:
    """Delete observation and log rows past the retention policy. Never trading records."""
    from app.retention import enforce

    session = session_factory()()
    try:
        deleted = enforce(session)
        log_collect(session, "retention", "retention pass", deleted)
        session.commit()
        return deleted
    except Exception as exc:
        session.rollback()
        return {"error": type(exc).__name__}
    finally:
        session.close()
