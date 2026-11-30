# Progress

Master spec: `docs/MASTER_SPEC.md`. Agent guide: `AGENTS.md`.

Status on 2026-11-30: **Phase 3 complete. Phase 4 not started.**

## Phase 1 — Foundation

Delivered:

- Monorepo: Next.js dashboard, FastAPI, PostgreSQL, Redis, Celery worker, Compose, GitHub Actions.
- Single-user auth with an HTTP-only session cookie, scrypt password check, CSRF header, and per-path rate limits.
- Alembic `0001_initial` (`audit_events`) and `0002_domain` (spec section 13 tables).
- Eleven module stubs and six provider slots.
- Paper gate. Orders return 403. Startup refuses non-paper mode and wallet-secret environment names.
- `/health` reports database, Redis, and worker heartbeat. `/api/v1` skeleton and `/api/v1/ws`.
- `docs/DEPLOYMENT.md` for VPS, Caddy TLS, backup, and restore.

Verified: backend pytest, frontend lint, `next build`, and `docker compose up` with `/health` ok.

## Phase 2 — Data infrastructure

Delivered:

- DexScreener (no key): latest Solana profiles, then pair snapshots. Live check stored token rows.
- Jupiter (no key required): `https://api.jup.ag/price/v3` and a SOL→USDC quote on `swap/v2/order` without a taker. The transaction field is removed before save. Keyless limit is 0.5 requests/second. An optional key raises that limit.
- Public Solana RPC: `getHealth`. `getSignaturesForAddress` runs only when `WATCHED_WALLETS` is set. Attribution stays `uncertain`.
- Helius: `getHealth` on `mainnet.helius-rpc.com` when `HELIUS_API_KEY` is set, otherwise `unavailable — needs credentials`. Verified live with `getHealth` after a key was supplied locally. Poll is every 5 minutes (1 credit each, about 288 credits/day). Hard cap is 10 requests/second. The 100-credit enhanced transaction API is not polled.
- Birdeye and X: implemented, idle until `BIRDEYE_API_KEY` or `X_BEARER_TOKEN` is set.
- Celery beat persists into `tokens`, `token_snapshots`, `liquidity_snapshots`, `market_events`, and, when configured, `wallet_transactions` and `social_posts`.
- Dashboard shows provider status and collected tokens. Empty prices stay empty.

Tests, last full run before Phase 3: **17 passed**. The current suite result is in the Phase 3 section.

## Phase 3 — Intelligence

Delivered:

- Wallet performance from stored transactions. Only `attribution_status=swap` rows with an explicit realized PnL enter win rate, ROI, drawdown, and classification. Uncertain rows are excluded and counted. Labels are the neutral section 5 names. A sample under five closed swaps stays `Newly discovered wallet`.
- Token risk from stored liquidity and, when public RPC returns them, mint and freeze authority. Unknown fields stay unknown. The result never says a token is safe.
- Market regime from stored Jupiter SOL prices and collected liquidity. Fewer than two SOL prices, median liquidity under $10,000, or an 8 percent SOL drop returns `NO TRADE`.
- Social extraction only when a stored post contains a known contract address. A ticker alone creates no call. Without `X_BEARER_TOKEN` the social factor is omitted, not scored as zero.
- Deterministic signal scores with spec section 9 weights. Missing factors are dropped and the remaining weights renormalized. `BUY` needs score at least 70, confidence at least 0.6, three factors, safety at least 55, a tradeable regime, and no 100 percent 24h expansion. One factor cannot buy. Results go to `trading_signals` and `signal_evidence`. Strategy `multi-signal` version 1 stays disabled.
- Celery task `atlas.collect.intelligence` every 300 seconds. Mint checks and one signer lookup use public RPC. Helius remains `getHealth` only.
- API: `/api/v1/signals`, wallet metrics, `/api/v1/social/calls`, and `/api/v1/analytics/performance`. The dashboard shows regime, factor breakdowns, and wallets.
- Section 17 tests for wallet performance, token risk, and signal scoring, plus a persistence test that writes no paper order, position, or trade.

Verified on 2026-11-30: **26 passed** (`cd backend && .venv/bin/pytest`). Frontend `npm run lint` and `npm run build` passed. Compose rebuilt healthy. `/health` reported phase 3, paper only, database, Redis, and worker ok. DexScreener, Jupiter, public RPC, and Helius `getHealth` were live. The intelligence pass stored 30 `WAIT` signals, one `NO TRADE` low-liquidity regime, five mint-authority checks, and one uncertain wallet. `paper_orders` stayed at 0. Worker logs did not contain the Helius key.

## Known limitations

- Token discovery is DexScreener's latest profile list, not a full scan of every launchpad.
- Provider observation time is the fetch time when the API does not send its own clock. Quality uses response age.
- Live wallet discovery reads one recent pair transaction on public RPC. That signer is stored without a realized PnL, so it does not become a reliable performance sample. Helius still does not download parsed wallet history.
- Social performance stays empty until posts exist and a mention has a price before and after it. The X adapter stays unavailable without `X_BEARER_TOKEN`.
- Jupiter 24h change is stored as percent (`priceChange24h * 100`). DexScreener `priceChange.h24` is already percent.
- Signal weights are the initial spec weights. They are not optimized. Most live signals stay `WAIT` because wallet and social factors are missing.
- The paper ledger is not implemented. Portfolio cash and equity are null. Signals are not orders.
- The dashboard is one operations page, not the section 12 page set.
- Retention periods are documented in `backend/app/retention.py` and are not enforced.
- Compose runs the API and worker on the host network so outbound provider calls work when the bridge has no route.
- Section 17 tests for slippage, fees, and paper PnL do not exist yet.

## Not started

Phase 4 paper trading, Phase 5 full dashboard, Phase 6 financial and recovery tests, Phase 7 deployment hardening beyond the current Compose file and `docs/DEPLOYMENT.md`.
