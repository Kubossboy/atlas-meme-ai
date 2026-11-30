"""Persist provider observations. Rows are written only from parsed provider payloads."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings
from app.models import (
    LiquiditySnapshot,
    MarketEvent,
    ProviderStatus,
    SocialPost,
    SystemLog,
    Token,
    TokenSnapshot,
    TrackedSocialAccount,
    Wallet,
    WalletTransaction,
)

_factory: sessionmaker | None = None


def session_factory() -> sessionmaker:
    global _factory
    if _factory is None:
        engine = create_engine(get_settings().database_url, pool_pre_ping=True)
        _factory = sessionmaker(engine, expire_on_commit=False)
    return _factory


def reset_session_factory() -> None:
    global _factory
    _factory = None


def _num(value) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        return Decimal(str(value))
    except Exception:
        return None


def record_provider(session: Session, provider_id: str, status: str, detail: str) -> None:
    row = session.scalar(select(ProviderStatus).where(ProviderStatus.provider_id == provider_id))
    now = datetime.now(timezone.utc)
    if row is None:
        session.add(
            ProviderStatus(
                provider_id=provider_id,
                status=status,
                detail=detail[:500],
                checked_at=now,
            )
        )
    else:
        row.status = status
        row.detail = detail[:500]
        row.checked_at = now
        row.updated_at = now


def upsert_token(session: Session, mint: str, symbol: str | None, name: str | None) -> Token:
    row = session.scalar(select(Token).where(Token.mint == mint))
    if row is None:
        row = Token(mint=mint, symbol=symbol, name=name)
        session.add(row)
        session.flush()
        return row
    if symbol and not row.symbol:
        row.symbol = symbol
    if name and not row.name:
        row.name = name
    return row


def store_market_rows(session: Session, rows: list[dict]) -> int:
    written = 0
    now = datetime.now(timezone.utc)
    for row in rows:
        mint = row.get("mint")
        if not mint:
            continue
        token = upsert_token(session, mint, row.get("symbol"), row.get("name"))
        source_id = str(row.get("source_id") or mint)
        recent = session.scalar(
            select(TokenSnapshot.id).where(
                TokenSnapshot.token_id == token.id,
                TokenSnapshot.source_provider == row["provider"],
                TokenSnapshot.source_identifier == source_id,
                TokenSnapshot.retrieved_at >= now - timedelta(seconds=45),
            )
        )
        if recent is not None:
            continue
        payload = {
            "price_usd": row.get("price_usd"),
            "liquidity_usd": row.get("liquidity_usd"),
            "market_cap": row.get("market_cap"),
            "volume_h24": row.get("volume_h24"),
            "price_change_24h": row.get("price_change_24h"),
            "quality": row["quality"],
            "dex": row.get("dex"),
            "block_id": row.get("block_id"),
        }
        session.add(
            TokenSnapshot(
                token_id=token.id,
                source_provider=row["provider"],
                source_identifier=source_id,
                observed_at=row.get("observed_at"),
                retrieved_at=row.get("retrieved_at") or now,
                quality_status=row["quality"],
                payload=payload,
            )
        )
        if row.get("liquidity_usd") is not None:
            session.add(
                LiquiditySnapshot(
                    token_id=token.id,
                    source_provider=row["provider"],
                    source_identifier=source_id,
                    observed_at=row.get("observed_at"),
                    retrieved_at=row.get("retrieved_at") or now,
                    quality_status=row["quality"],
                    payload={"liquidity_usd": row.get("liquidity_usd")},
                )
            )
        written += 1
    return written


def store_wallet_events(session: Session, events: list[dict]) -> int:
    written = 0
    for event in events:
        address = event["address"]
        wallet = session.scalar(select(Wallet).where(Wallet.address == address))
        if wallet is None:
            wallet = Wallet(address=address, chain="solana", classification=None)
            session.add(wallet)
            session.flush()
        exists = session.scalar(
            select(WalletTransaction.id).where(WalletTransaction.signature == event["signature"])
        )
        if exists is not None:
            continue
        status = event.get("attribution_status")
        if status not in {"swap", "uncertain"}:
            status = "uncertain"
        raw = {
            "provider": event["provider"],
            "err": event.get("err"),
            "tx_type": event.get("tx_type"),
            "quality": event.get("quality"),
        }
        for key in (
            "side",
            "mint",
            "realized_pnl_usd",
            "unrealized_pnl_usd",
            "cost_basis_usd",
            "notional_usd",
            "holding_seconds",
            "early_entry",
        ):
            if key in event:
                raw[key] = event[key]
        session.add(
            WalletTransaction(
                wallet_id=wallet.id,
                signature=event["signature"],
                slot=event.get("slot"),
                observed_at=event.get("observed_at"),
                retrieved_at=event.get("retrieved_at") or datetime.now(timezone.utc),
                attribution_status=status,
                raw=raw,
            )
        )
        written += 1
    return written


def store_posts(session: Session, posts: list[dict]) -> int:
    written = 0
    for post in posts:
        handle = str(post.get("author_id") or "unknown")
        account = session.scalar(
            select(TrackedSocialAccount).where(
                TrackedSocialAccount.platform == "x",
                TrackedSocialAccount.handle == handle,
            )
        )
        if account is None:
            account = TrackedSocialAccount(platform="x", handle=handle, external_id=handle, enabled=True)
            session.add(account)
            session.flush()
        exists = session.scalar(
            select(SocialPost.id).where(
                SocialPost.account_id == account.id,
                SocialPost.external_id == post["external_id"],
            )
        )
        if exists is not None:
            continue
        session.add(
            SocialPost(
                account_id=account.id,
                external_id=post["external_id"],
                published_at=post.get("published_at"),
                text=post.get("text"),
                raw={"provider": "x", "quality": post.get("quality")},
                retrieved_at=post.get("retrieved_at") or datetime.now(timezone.utc),
            )
        )
        written += 1
    return written


def store_quote(session: Session, quote: dict) -> None:
    session.add(
        MarketEvent(
            token_id=None,
            event_type="jupiter_quote",
            source_provider="jupiter",
            observed_at=quote.get("observed_at"),
            retrieved_at=quote.get("retrieved_at") or datetime.now(timezone.utc),
            payload={
                "input_mint": quote["input_mint"],
                "output_mint": quote["output_mint"],
                "in_amount": quote["in_amount"],
                "out_amount": quote["out_amount"],
                "price_impact_pct": quote.get("price_impact_pct"),
                "quality": quote["quality"],
            },
        )
    )


def log_collect(session: Session, provider_id: str, message: str, detail: dict) -> None:
    session.add(
        SystemLog(
            level="info",
            event_type="collect",
            message=message,
            detail={"provider": provider_id, **detail},
        )
    )
