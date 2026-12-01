# Progress

Master spec: `docs/MASTER_SPEC.md`. Agent guide: `AGENTS.md`.

Status on 2026-12-01: **Phase 4 complete. Phase 5 (dashboard) is next.**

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

## Phase 4 — Paper trading

Delivered (`backend/app/paper/`, migration `0003_paper_ledger`):

- **Ledger.** `paper_ledger_entries` holds every cash movement. Cash is the sum of `amount`. The $500 starting deposit has the fixed key `initial_deposit` and is written once, so a restart or a crashed worker never resets the book. Buys debit notional and fees; sells credit proceeds and debit fees. Cost basis includes buy fees. Realized PnL = proceeds − fees − released cost. Equity = cash + marked positions = starting capital + realized + unrealized.
- **Decimal money.** All amounts are `Decimal` and `Numeric(38,18)` columns. USD amounts and quantities are rounded to 12 decimals and prices to 18 where they are created, so the stored rows reconcile exactly.
- **Execution simulator** (`simulator.py`): quote price and pool liquidity from the latest stored snapshot, constant-product price impact on half the liquidity (buy and sell side), base slippage plus latency drift, swap fee, network fee and priority fee, partial fills at the 3% impact cap, and rejection for missing price, missing liquidity, unknown time, stale data (> 180 s), or below-minimum size. Deterministic.
- **Risk engine** (`risk.py`): risk-based sizing (equity × risk per trade ÷ stop distance) capped by max position size, exposure room, and cash after fees. Refuses entries for max open positions, token concentration, daily loss limit, exposure limit, low cash, and liquidity under $10,000. Refusals are stored in `risk_events` (deduplicated for an hour).
- **Exits** (`exits.py`): stop loss (−15%), partial take profit (+30%, sells 50% and moves the stop to breakeven), take profit (+100%), trailing stop (20% from the high, active after the partial), safety failure (latest signal risk score > 60), and max holding time (72 h).
- **Engine** (`engine.py`, Celery `atlas.paper.cycle` every 60 s): advisory lock so only one cycle runs, marks positions, runs exits, opens entries from fresh `BUY` signals when the bot is `running`, and stores a portfolio snapshot. `paused` manages exits only. `stopped` only marks. Stale data defers an exit and keeps the position with its levels.
- **Idempotency.** One entry order per signal (`entry:signal:{id}` unique key), one open position per token (partial unique index), and exit keys per position and sequence.
- **Settings.** Every spec section 10 default is adjustable through `GET/PUT /api/v1/paper/settings` with validation (for example risk per trade cannot exceed max risk per trade). Starting capital is locked once the deposit exists (409).
- **API.** `/api/v1/portfolio`, `/portfolio/history`, `/positions?status=open|closed|all`, `/trades`, `/paper/orders`, `/risk/events`, `/paper/settings`. `POST /api/v1/execution/orders` still returns 403. There is still no signer and no chain submission.

Verified on 2026-12-01: **56 passed** (`.venv/bin/pytest --deselect tests/test_providers.py::test_logs_redact_api_key_query`). That one live smoke test needs outbound access to public Solana RPC and failed only because the build sandbox's proxy blocked it. New tests cover fills, slippage, fees, partial and failed fills, sizing, every risk limit, stop loss, take profit, trailing stop, max holding, ledger reconciliation (cash = ledger = replay of fills, equity = cash + marks = capital + realized + unrealized, quantities reconcile), duplicate signals, restart without a second deposit, stale data, paused and stopped states, the daily loss limit, and the API. `alembic downgrade 0002_domain` and `upgrade head` both ran. A real Celery worker wrote the deposit once and stored snapshots. Providers were blocked by the sandbox network, so no live paper trade happened there.

## Known limitations

- Token discovery is DexScreener's latest profile list, not a full scan of every launchpad.
- Provider observation time is the fetch time when the API does not send its own clock. Quality uses response age.
- Live wallet discovery reads one recent pair transaction on public RPC. That signer is stored without a realized PnL, so it does not become a reliable performance sample. Helius still does not download parsed wallet history.
- Social performance stays empty until posts exist and a mention has a price before and after it. The X adapter stays unavailable without `X_BEARER_TOKEN`.
- Jupiter 24h change is stored as percent (`priceChange24h * 100`). DexScreener `priceChange.h24` is already percent.
- Signal weights are the initial spec weights. They are not optimized. Most live signals stay `WAIT` because wallet and social factors are missing.
- Paper fills are estimated from the latest DexScreener price and pool liquidity with a constant-product model. There is no historical pool state, no per-token Jupiter quote (keyless rate limit is 0.5 requests/second), and no route through several pools. Latency is a fixed adverse drift, not a replay of later prices.
- Positions are marked at the stored provider price, not at the executable sell price, so unrealized PnL does not include exit slippage.
- Exits run once per cycle (60 s) on stored snapshots (DexScreener every 90 s). A gap through the stop fills at the lower observed price.
- Live signals rarely reach `BUY` because wallet and social factors are usually missing, so few paper trades are expected without X or wallet data.
- The dashboard is one operations page, not the section 12 page set.
- Retention periods are documented in `backend/app/retention.py` and are not enforced.
- Compose runs the API and worker on the host network so outbound provider calls work when the bridge has no route.

## Not started

Phase 5 full dashboard (including settings controls and portfolio pages), Phase 6 financial and recovery tests, Phase 7 deployment hardening beyond the current Compose file and `docs/DEPLOYMENT.md`.
