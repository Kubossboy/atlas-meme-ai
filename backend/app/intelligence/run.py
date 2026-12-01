"""Build and store intelligence rows from observations already in the database."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.intelligence.market import MIN_TRADEABLE_LIQUIDITY_USD, regime_from_observations
from app.intelligence.risk import assess_token
from app.intelligence.signals import WEIGHTS, score_signal
from app.intelligence.social import extract_calls
from app.intelligence.wallets import performance_from_events
from app.models import (
    MarketEvent,
    SignalEvidence,
    SocialCall,
    SocialPost,
    StrategyVersion,
    Token,
    TokenSnapshot,
    TradingSignal,
    TradingStrategy,
    Wallet,
    WalletPerformance,
    WalletTransaction,
)
from app.providers.jupiter import SOL_MINT


def _float(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def refresh_wallet_performance(session: Session) -> int:
    wallets = session.scalars(select(Wallet)).all()
    updated = 0
    for wallet in wallets:
        events = []
        rows = session.scalars(
            select(WalletTransaction).where(WalletTransaction.wallet_id == wallet.id)
        ).all()
        for row in rows:
            raw = row.raw or {}
            events.append(
                {
                    "attribution_status": row.attribution_status,
                    "side": raw.get("side"),
                    "realized_pnl_usd": raw.get("realized_pnl_usd"),
                    "unrealized_pnl_usd": raw.get("unrealized_pnl_usd"),
                    "cost_basis_usd": raw.get("cost_basis_usd"),
                    "notional_usd": raw.get("notional_usd"),
                    "holding_seconds": raw.get("holding_seconds"),
                    "early_entry": raw.get("early_entry"),
                    "observed_at": row.observed_at,
                }
            )
        metrics = performance_from_events(events)
        wallet.classification = metrics["classification"]
        existing = session.scalar(select(WalletPerformance).where(WalletPerformance.wallet_id == wallet.id))
        now = datetime.now(timezone.utc)
        if existing is None:
            session.add(WalletPerformance(wallet_id=wallet.id, metrics=metrics, calculated_at=now))
        else:
            existing.metrics = metrics
            existing.calculated_at = now
            existing.updated_at = now
            flag_modified(existing, "metrics")
        updated += 1
    return updated


def _latest_snapshots(session: Session) -> list[tuple[Token, TokenSnapshot]]:
    tokens = session.scalars(select(Token).where(Token.mint != SOL_MINT)).all()
    pairs = []
    for token in tokens:
        snap = session.scalar(
            select(TokenSnapshot)
            .where(TokenSnapshot.token_id == token.id)
            .order_by(TokenSnapshot.retrieved_at.desc())
        )
        if snap is not None:
            pairs.append((token, snap))
    return pairs


def _sol_prices(session: Session) -> list[float]:
    token = session.scalar(select(Token).where(Token.mint == SOL_MINT))
    if token is None:
        return []
    snaps = session.scalars(
        select(TokenSnapshot)
        .where(TokenSnapshot.token_id == token.id, TokenSnapshot.source_provider == "jupiter")
        .order_by(TokenSnapshot.retrieved_at.asc())
    ).all()
    prices = []
    for snap in snaps:
        price = _float((snap.payload or {}).get("price_usd"))
        if price is not None:
            prices.append(price)
    return prices


def _strategy_version(session: Session) -> StrategyVersion:
    strategy = session.scalar(select(TradingStrategy).where(TradingStrategy.name == "multi-signal"))
    if strategy is None:
        strategy = TradingStrategy(name="multi-signal", enabled=False)
        session.add(strategy)
        session.flush()
    version = session.scalar(
        select(StrategyVersion).where(StrategyVersion.strategy_id == strategy.id, StrategyVersion.version == 1)
    )
    if version is None:
        version = StrategyVersion(
            strategy_id=strategy.id,
            version=1,
            config={"weights": WEIGHTS, "note": "initial spec weights, not optimized"},
            approved=False,
        )
        session.add(version)
        session.flush()
    return version


def _authorities(session: Session, token: Token) -> dict:
    event = session.scalar(
        select(MarketEvent)
        .where(MarketEvent.token_id == token.id, MarketEvent.event_type == "mint_authorities")
        .order_by(MarketEvent.retrieved_at.desc())
    )
    if event is None:
        return {"mint_authority_active": None, "freeze_authority_active": None}
    payload = event.payload or {}
    return {
        "mint_authority_active": payload.get("mint_authority_active"),
        "freeze_authority_active": payload.get("freeze_authority_active"),
    }


def _wallet_factor(session: Session, mint: str) -> tuple[float | None, str]:
    rows = session.scalars(select(WalletTransaction).where(WalletTransaction.attribution_status == "swap")).all()
    events = []
    for row in rows:
        raw = row.raw or {}
        if raw.get("mint") != mint or raw.get("realized_pnl_usd") is None:
            continue
        events.append(
            {
                "attribution_status": row.attribution_status,
                "side": raw.get("side"),
                "realized_pnl_usd": raw.get("realized_pnl_usd"),
                "cost_basis_usd": raw.get("cost_basis_usd"),
                "notional_usd": raw.get("notional_usd"),
                "holding_seconds": raw.get("holding_seconds"),
                "early_entry": raw.get("early_entry"),
                "observed_at": row.observed_at,
            }
        )
    if not events:
        return None, "no closed swap with a stored result for this mint"
    metrics = performance_from_events(events)
    if not metrics["reliable"] or metrics["reputation_score"] is None:
        return None, f"{metrics['reliable_sample_size']} closed swaps on this mint; five are required"
    return metrics["reputation_score"], "reputation from closed swaps on this mint"


def _social_factor(session: Session, token: Token) -> tuple[float | None, str]:
    posts_exist = session.scalar(select(SocialPost.id).limit(1))
    call = session.scalar(
        select(SocialCall).where(SocialCall.token_id == token.id).order_by(SocialCall.called_at.asc())
    )
    if call is None:
        if posts_exist is None:
            return None, "unavailable — needs X_BEARER_TOKEN"
        return None, "no stored contract mention"
    if call.called_at is None:
        return None, "mention stored, publication time missing"
    snaps = session.scalars(
        select(TokenSnapshot).where(TokenSnapshot.token_id == token.id).order_by(TokenSnapshot.retrieved_at.asc())
    ).all()
    before = None
    after = None
    for snap in snaps:
        price = _float((snap.payload or {}).get("price_usd"))
        stamp = snap.observed_at or snap.retrieved_at
        if price is None or stamp is None:
            continue
        if stamp <= call.called_at:
            before = price
        elif after is None:
            after = price
    if before is None or after is None or before == 0:
        return None, "mention stored, return not measurable yet"
    change_pct = (after / before - 1) * 100
    score = round(max(0.0, min(100.0, 50 + change_pct)), 2)
    return score, f"measured return {change_pct:.2f} percent from snapshots around the mention"


def score_stored_tokens(session: Session) -> dict:
    pairs = _latest_snapshots(session)
    liquidities = []
    for _token, snap in pairs:
        liquidity = _float((snap.payload or {}).get("liquidity_usd"))
        if liquidity is not None:
            liquidities.append(liquidity)
    tradeable = [value for value in liquidities if value >= MIN_TRADEABLE_LIQUIDITY_USD]
    regime = regime_from_observations(
        _sol_prices(session),
        median_liquidity_usd=float(median(tradeable)) if tradeable else None,
        new_token_count=len(pairs),
        tradeable_token_count=len(tradeable),
    )
    regime["all_tokens_median_liquidity_usd"] = float(median(liquidities)) if liquidities else None
    now = datetime.now(timezone.utc)
    session.add(
        MarketEvent(
            token_id=None,
            event_type="market_regime",
            source_provider="atlas",
            observed_at=now,
            retrieved_at=now,
            payload=regime,
        )
    )
    version = _strategy_version(session)
    known_mints = {token.mint for token, _snap in pairs}
    _extract_social(session, known_mints)
    written = 0
    for token, snap in pairs[:30]:
        payload = snap.payload or {}
        facts = _authorities(session, token)
        facts["liquidity_usd"] = _float(payload.get("liquidity_usd"))
        facts["price_change_24h"] = _float(payload.get("price_change_24h"))
        risk = assess_token(facts)
        change = facts["price_change_24h"]
        momentum = None
        if change is not None:
            momentum = max(0.0, min(100.0, 50 + change))
        wallet_score, wallet_note = _wallet_factor(session, token.mint)
        social_score, social_note = _social_factor(session, token)
        market_score = 30.0 if regime["recommendation"] == "NO TRADE" else 70.0 if regime["regime"] == "strong market" else 50.0
        if regime["regime"] == "insufficient data":
            market_score = None
        result = score_signal(
            {
                "smart_wallet": {"score": wallet_score, "note": wallet_note},
                "social": {"score": social_score, "note": social_note},
                "onchain_momentum": {"score": momentum, "note": "24h percent change from the stored snapshot" if momentum is not None else "no 24h change stored"},
                "token_safety": {"score": risk["safety_score"], "note": ", ".join(risk["confirmed_facts"] + risk["risk_indicators"]) or "partial safety data"},
                "market": {"score": market_score, "note": regime["regime"]},
            },
            market_recommendation=regime["recommendation"],
            extreme_expansion=risk["extreme_expansion"],
            open_position=False,
        )
        latest = session.scalar(
            select(TradingSignal)
            .where(TradingSignal.token_id == token.id)
            .order_by(TradingSignal.created_at.desc())
        )
        if (
            latest is not None
            and latest.action == result["action"]
            and (latest.scores or {}).get("score") == result["score"]
            and latest.created_at >= now - timedelta(minutes=20)
        ):
            continue
        signal = TradingSignal(
            token_id=token.id,
            strategy_version_id=version.id,
            action=result["action"],
            scores=result,
        )
        session.add(signal)
        session.flush()
        session.add(
            SignalEvidence(
                signal_id=signal.id,
                source="phase3",
                detail={
                    "confirmed_facts": risk["confirmed_facts"],
                    "risk_indicators": risk["risk_indicators"],
                    "unknown": risk["unknown"],
                    "data_quality": risk["data_quality"],
                    "snapshot_quality": snap.quality_status,
                },
            )
        )
        written += 1
    return {"signals": written, "regime": regime["regime"], "recommendation": regime["recommendation"]}


def _extract_social(session: Session, known_mints: set[str]) -> list[SocialCall]:
    posts = session.scalars(select(SocialPost)).all()
    existing = {(row.post_id, row.mint) for row in session.scalars(select(SocialCall)).all() if row.mint}
    created = []
    for post in posts:
        for call in extract_calls(post.text, known_mints=known_mints):
            if (post.id, call["mint"]) in existing:
                continue
            token = session.scalar(select(Token).where(Token.mint == call["mint"]))
            row = SocialCall(
                post_id=post.id,
                account_id=post.account_id,
                token_id=token.id if token is not None else None,
                ticker=None,
                mint=call["mint"],
                evidence=call["evidence"],
                called_at=post.published_at,
            )
            session.add(row)
            created.append(row)
            existing.add((post.id, call["mint"]))
    return created


def enrich_chain_facts(session: Session, rpc_url: str, **http_kwargs) -> dict:
    """A few public-RPC reads. Does not use Helius credits."""
    from app.collectors.store import store_wallet_events
    from app.providers.solana_rpc import fetch_mint_authorities, fetch_signatures, fetch_signer

    checked = 0
    discovered = 0
    now = datetime.now(timezone.utc)
    for token, snap in _latest_snapshots(session)[:5]:
        recent = session.scalar(
            select(MarketEvent.id).where(
                MarketEvent.token_id == token.id,
                MarketEvent.event_type == "mint_authorities",
                MarketEvent.retrieved_at >= now - timedelta(hours=6),
            )
        )
        if recent is not None:
            continue
        try:
            authorities = fetch_mint_authorities(token.mint, rpc_url, **http_kwargs)
        except Exception:
            continue
        remember_authorities(session, token, authorities)
        checked += 1
        if discovered == 0 and snap.source_identifier:
            try:
                signatures = fetch_signatures(snap.source_identifier, rpc_url, **http_kwargs)
            except Exception:
                signatures = []
            if signatures:
                signer = None
                try:
                    signer = fetch_signer(signatures[0]["signature"], rpc_url, **http_kwargs)
                except Exception:
                    signer = None
                if signer and signer.get("address"):
                    store_wallet_events(
                        session,
                        [
                            {
                                "provider": "solana_rpc",
                                "address": signer["address"],
                                "signature": signer["signature"],
                                "slot": signatures[0].get("slot"),
                                "err": None,
                                "observed_at": signatures[0].get("observed_at"),
                                "retrieved_at": signatures[0].get("retrieved_at"),
                                "quality": "delayed",
                                "attribution_status": signer["attribution_status"],
                                "mint": token.mint,
                            }
                        ],
                    )
                    discovered += 1
    return {"authorities": checked, "wallets": discovered}


def remember_authorities(session: Session, token: Token, authorities: dict) -> None:
    now = datetime.now(timezone.utc)
    recent = session.scalar(
        select(MarketEvent.id).where(
            MarketEvent.token_id == token.id,
            MarketEvent.event_type == "mint_authorities",
            MarketEvent.retrieved_at >= now - timedelta(hours=6),
        )
    )
    if recent is not None:
        return
    session.add(
        MarketEvent(
            token_id=token.id,
            event_type="mint_authorities",
            source_provider="solana_rpc",
            observed_at=now,
            retrieved_at=now,
            payload=authorities,
        )
    )

