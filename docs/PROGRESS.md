# Progress

Master spec: `docs/MASTER_SPEC.md`. Agent guide: `AGENTS.md`.

Status on 2026-12-01: **Phases 1–7 complete.** The platform is ready to run on a VPS. Remaining work is listed under Known limitations.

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

## Phase 5 — Dashboard

Delivered:

- **Twelve pages** (spec section 12), each reading only real endpoints: Overview, Token Scanner, Smart Wallets, Trader Intelligence, X Intelligence, AI Decision Engine, Live Paper Trades, Portfolio, Performance Analytics, Strategy Lab, Activity Logs, Settings. Next.js App Router routes under `frontend/app/`, a shared shell in `frontend/components/atlas/shell.tsx` (sign-in, navigation, live health over the WebSocket), and a polling hook `frontend/lib/use-api.ts` (5–30 s). Graphite dark theme with restrained gain and loss colors. Desktop-first; no horizontal scroll at 390 px.
- **Controls with backend effects:** start, pause (stop new entries), resume, stop; close a paper position (`POST /api/v1/paper/positions/{id}/close`, simulated sell, audited); enable or disable a strategy (`PATCH /api/v1/strategies/{id}`); edit every risk setting (`PUT /api/v1/paper/settings`, field errors shown); manage the wallet watchlist (`PUT /api/v1/settings/watchlist`, used by the Solana collector together with `WATCHED_WALLETS`); manage monitored X accounts (`POST/PATCH /api/v1/social/accounts`, the X collector searches `from:` those handles); test-fetch a provider.
- **Strategy gate.** The paper engine now skips `BUY` signals whose strategy is disabled. `multi-signal` is created disabled, so **the bot opens nothing until you enable it in Strategy Lab.**
- **Analytics.** `GET /api/v1/analytics/paper`: win rate, ROI, profit factor, max drawdown, average win and loss, per-strategy comparison, exit reasons (`app/paper/analytics.py`). Labeled as simulated, in-sample results.
- **Token scanner data.** `/api/v1/tokens` now returns market cap, 24h volume, 24h change, DEX, and the latest signal with its safety score.
- **Market regime change (option B).** The low-liquidity rule now uses only tokens with at least $10,000 liquidity and needs three of them. Fresh micro-cap launches no longer force `NO TRADE` for the whole market; each one is still refused by the paper engine's minimum liquidity.
- CORS now allows `PUT` and `PATCH` (the settings form failed without it; a test covers the preflight).

Verified on 2026-12-01: **64 passed** (`cd backend && .venv/bin/pytest`, including the live public-endpoint test). Frontend `npm run lint` and `npm run build` passed. In a real browser (Playwright, Chromium) against a running API, worker, and live DexScreener/Jupiter/RPC data, all twelve pages loaded without errors; stop, start, saving a risk setting, a rejected invalid risk setting, and a rejected invalid wallet address all worked; four pages had no horizontal overflow at 390 px. The positions, fills, orders, closing a position, and the equity chart were checked against a throwaway database filled with the test fixtures, because live signals did not reach `BUY` during the session.

Live observation: with option B the regime became `TRADEABLE` once three liquid tokens were collected, and the best live score reached 75. Signals still stayed `WAIT` because confidence was 0.55: without wallet and X data only three factors (weights 0.20 + 0.20 + 0.15) exist, and `BUY` needs confidence 0.6. That rule is unchanged.

## Phase 6 — Testing

Delivered:

- **WebSocket events** (`app/ws.py`). After sign-in, `/api/v1/ws` sends `subscribed`, then every two seconds `system.health` plus one event per new row in `tokens`, `wallets`, `social`, `signals`, `paper_trades`, and `portfolio`. Cursors start at the newest row on connect, so only new rows are sent; events come from stored rows only. The dashboard refreshes the matching pages on each event (`useApi(path, interval, channels)`), with polling kept as a fallback.
- **Reliability tests** (`tests/test_reliability.py`): provider outage (HTTP 503 and connection refused store nothing and mark the provider `unavailable`, also in the API), an outage with an open position (exit deferred, position and stop kept, new entries refused as stale), provider rate limit and `retry-after`, API rate limit (429), two concurrent paper cycles (the advisory lock skips the second), three worker restarts through the Celery job (one deposit, one position), duplicate wallet events and posts, partial data (missing liquidity stays null and blocks the trade), and database reconnection after every connection is killed (sync pool and API pool).
- **WebSocket tests** (`tests/test_ws.py`): event collection per channel, and a real socket that refuses an anonymous client (4401) and pushes a newly stored signal.
- **End-to-end browser tests** (`frontend/e2e/dashboard.test.mjs`, `npm run e2e`, Playwright 1.63.0 pinned): wrong password refused, sign-in, all twelve pages load without errors, token discovery and a BUY signal visible, the paper order and open position listed, pause/stop/start reflected in the backend, a risk setting saved and an invalid one rejected, closing a position updates trades, portfolio, and performance, live orders still 403, and no horizontal scroll at 390 px on every page. They run against a database seeded by `python -m tests.e2e_seed` (fixture prices, never market data; it refuses any database whose name lacks `e2e`).
- **CI job `e2e`** runs the same stack in GitHub Actions after the backend and frontend jobs.

Fixed because of these tests:

- The API rate limiter raised from inside middleware, so a limited request logged a full traceback before the error handler answered. It now returns the 429 directly.
- The AI Decision Engine page crashed when a signal had no stored reasons or factors. It now shows "no reason stored".

Verified on 2026-12-01: **76 passed** (`cd backend && .venv/bin/pytest`, including the live public-endpoint test). **10 passed** (`cd frontend && npm run e2e` against a local seeded stack). Lint and build passed. The new CI job has not run on GitHub yet at the time of writing.

## Phase 7 — Deployment

Delivered:

- **Compose hardening** (`docker-compose.yml`): every published port binds to `127.0.0.1` (Docker bypasses `ufw`); `POSTGRES_PASSWORD` comes from `.env` and production refuses the sample one; the API trusts proxy headers from `127.0.0.1` only; health checks on all five services, including the dashboard; log rotation (10 MB × 5); grace periods so the worker finishes a paper cycle on shutdown; the worker waits for the API's migrations; Redis capped at 256 MB with `noeviction`; dashboard build URLs from `.env`.
- **Caddy** (`deploy/Caddyfile`): one HTTPS origin for the dashboard, API, and WebSocket, with HSTS and security headers.
- **Backup and restore** (`scripts/backup.sh`, `scripts/restore.sh`): verified `pg_dump` archives with rotation; a restore that stops the stack, recreates the database, restores, runs the ledger check, and starts the stack, with a typed confirmation.
- **Ledger check** (`python -m app.paper.check`): one deposit, ledger cash equals the replay of all fills, quantities and realized PnL match trades, one open position per token, equity identity.
- **Retention enforcement**: daily `atlas.retention` worker job; trading records are never deleted.
- **CI**: read-only token permissions, one run per branch at a time, and a `compose` job that builds both images, starts the whole stack, checks that no port binds to `0.0.0.0`, runs a backup, and runs the ledger check. The `e2e` job from Phase 6 stays.
- **`docs/DEPLOYMENT.md`** rewritten: install, `.env`, Caddy, firewall, updates, monitoring, recovery behavior, backup schedule with off-site copy, restore, retention.

Verified on 2026-12-01: **79 passed** (`cd backend && .venv/bin/pytest`). In Docker, all five services became healthy, every port listened on `127.0.0.1` only, the worker collected live DexScreener, Jupiter, and RPC data, and the ledger wrote one deposit. A backup, a deliberate deletion of snapshots, and a restore recovered the data with a passing ledger check. Killing the worker process made Docker restart it, healthy within 45 seconds. `docker compose down` and `up` kept one deposit. The images were built in the session's sandbox with its proxy certificate added in a throwaway Dockerfile copy; the repository Dockerfiles are unchanged and are built in CI without it. The Phase 6 CI run passed all four jobs on GitHub, including `e2e`.

## After Phase 7: free hosting, Cloudflare Tunnel, phone app

- **Single entry point:** Compose service `proxy` (Caddy, `deploy/Caddyfile.local`) serves the dashboard and the API on one origin at `http://127.0.0.1:8080`.
- **Same-origin dashboard:** the Docker build leaves `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_WS_URL` empty, so the dashboard calls the API and WebSocket on its own address. The API accepts a browser `Origin` equal to the request host as well as `CORS_ORIGINS` (tests cover a tunnel host and a cross-site refusal).
- **Cloudflare Tunnel:** Compose profiles `quick-tunnel` (random `trycloudflare.com` address, no account) and `tunnel` (named tunnel with `CLOUDFLARE_TUNNEL_TOKEN`). `deploy/Caddyfile` now forwards to the proxy.
- **PWA:** web app manifest, icons, and Apple web app metadata, so the dashboard installs to a phone home screen. No offline cache on purpose.
- **Fonts bundled** (`geist` package) so image builds no longer need Google Fonts.
- **`docs/FREE_HOSTING.md`:** Czech step-by-step guide for Oracle Cloud Always Free or an own PC, Cloudflare Tunnel and Access, and installing on the phone.

Verified on 2026-12-01: **81 passed** (backend). Lint and build passed. With Postgres, Redis, API, worker, and the proxy in Docker and the dashboard built for same origin, a Pixel 7 emulation signed in through `http://127.0.0.1:8080`, every API call went to that origin, the WebSocket connected, Chrome reported no installability errors, and nothing overflowed horizontally. Not verified here: the Cloudflare tunnel itself (the sandbox's DNS blocks `api.trycloudflare.com`), and the frontend Docker image (the sandbox proxy broke `npm ci` inside the build; the CI `compose` job builds it).

## Browser dashboard on GitHub Pages

The owner wanted the full dashboard without running a server. https://kubossboy.github.io/atlas-meme-ai/ now serves the twelve-page Next.js dashboard as a static export (`NEXT_PUBLIC_ATLAS_MODE=browser`, `NEXT_PUBLIC_BASE_PATH=/atlas-meme-ai`). A first, simpler standalone page ("ATLAS Lite", `lite/`) was replaced by it the same day.

- `frontend/lib/local/engine.js`: the backend's simulator, sizing, risk limits, exits, regime, and safety in JavaScript, plus an order book, risk events, the last token list, and a full equity history. `data.js`: DexScreener and Jupiter (price v3, tokens v2 audit for mint/freeze authority and top-holder share; the public Solana RPC refuses browser requests).
- `frontend/lib/local/server.ts`: answers the dashboard's `/api/v1` routes in the backend's shapes. Wallet, X, and watchlist routes answer "needs the server version". `POST /execution/orders` answers 403.
- `frontend/lib/local/runner.ts`: one cycle per minute while a tab is open, account in `localStorage`, the same `atlas:<channel>` refresh events as the WebSocket.
- No sign-in in browser mode (the account lives in the browser). Settings adds backup, restore, and reset (typed `RESET`) for the browser account.
- Factors: momentum 0.20, safety 0.20, market 0.15, trading activity 0.15; unchanged BUY rule.
- `pages.yml` tests the engine, builds the export, and publishes it to `gh-pages` from `main`. CI also builds browser mode.

Verified on 2026-12-01: 10 engine tests pass. The export, served under `/atlas-meme-ai/`, loaded all twelve pages in Chromium against live DexScreener and Jupiter data with no page errors (37 tokens scored, regime neutral and tradeable, no BUY at that moment). With a seeded account, the trades, portfolio, and performance pages showed the fills, equity chart, and statistics, and closing a position from the trades page sold it and recorded the fill. GitHub's `pages-build-deployment` run succeeded. The published URL itself could not be opened from the build sandbox.

Limits: trades only while a tab is open (phones pause background tabs); each browser keeps its own account; X intelligence needs the server.

## Smart wallets in browser mode (Helius)

The owner asked for top-trader wallets (Fomo, Axiom). Neither offers a public API, so the owner adds public addresses by hand (from Kolscan, GMGN, or Axiom profiles) and supplies their own free Helius key.

- Settings, "Helius API key" (browser mode only): the key is tested with `getSlot` before it is saved, kept in `localStorage["atlas-helius-key"]`, sent only to `mainnet.helius-rpc.com`, and excluded from the account backup. Show, test, and remove buttons.
- Settings, "Wallet watchlist": up to 25 base58 addresses, validated, stored in the browser account.
- `frontend/lib/local/wallets.js`: each wallet is polled at most every 3 minutes (`getSignaturesForAddress`, 10 signatures, cursor `until` the last seen; first poll looks back 24 hours), then `getTransaction` (jsonParsed). A token gained while the wallet paid SOL, USDC, or USDT is a buy; a token given up while it received them is a sell. Transfers and airdrops are ignored. The last 500 events are kept and de-duplicated by signature and mint.
- Engine factor `smart_money` (weight 0.25): distinct watched wallets that traded the token in the last 6 hours. 1 buyer = 60, +15 per extra buyer, -15 per seller; sellers only = 40 (-10 each); no watched activity = no data (null). With it, confidence can reach 0.95, so tokens that watched wallets buy can clear the BUY rule. Tokens bought recently are added to the priced and scored list (up to 15).
- Smart Wallets page in browser mode: "Smart money now", watched wallets with poll status, and the activity feed with Solscan links. The Helius provider row and the Smart Wallet Intelligence module show live or unavailable with the reason.
- Not built: an automatic leaderboard (Solana Tracker needs a second key; the owner chose Helius only for now) and wallet PnL.

Verified on 2026-12-01: 20 browser tests pass (`engine.test.mjs`, `wallets.test.mjs`, including a mocked Helius poll). In Chromium against the export, with Helius mocked: saving a key ran the test call, the key stayed out of the account backup, a watched wallet's buy appeared on the Smart Wallets page, and no page had errors. A real Helius key was not available in the sandbox.

## Shared cloud deployment (Cloudflare Workers, free plan)

The owner wanted one dashboard that everyone sees, running without an open tab, that the owner can still change from the page.

- `cloud/`: one Worker (`src/worker.ts`) serves the dashboard (static export built with `NEXT_PUBLIC_ATLAS_MODE=cloud`, Workers static assets) and forwards `/api/*` and `/health` to one Durable Object (`AtlasEngine`, SQLite storage, free plan). The object keeps the paper account (each top-level field is its own storage value) and runs a pass every 60 seconds with an alarm; a cron every 5 minutes re-arms the alarm if it is lost.
- Shared code: `frontend/lib/local/api-core.ts` (the `/api/v1` routes, used by browser mode through `server.ts` and by the Worker) and `cycle.ts` (wallet poll, market fetch, paper cycle, used by `runner.ts` and the Worker). Wallet polling takes a request budget (20 per pass, about 0.9M Helius credits a month at most) because the free plan allows 50 outgoing requests per invocation; it works oldest first so the budget never skips a transaction.
- Access: every GET is public. Changes need the owner session: `POST /auth/login` checks `ATLAS_ADMIN_PASSWORD` (constant-time), sets an HMAC-signed `HttpOnly; Secure; SameSite=Strict` cookie for 30 days, and every change also needs the double-submit CSRF token. Five wrong passwords lock sign-in for 15 minutes. Cross-origin changes are refused. `POST /execution/orders` still answers 403. Changing the password ends every session.
- Dashboard in cloud mode: viewers see everything and get an "Owner sign-in" button; a viewer's change answers "Sign in as the owner to change this." Settings, Cloud account: owner-only backup download and restore (a browser-mode backup restores into the cloud). The Helius key is the `HELIUS_API_KEY` secret.
- `.github/workflows/cloud.yml`: on push to `main` or `phase-4-paper-trading` (and by hand) it tests the engine, builds the cloud export, typechecks the Worker, and with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set deploys with `wrangler deploy --secrets-file` (password at least 12 characters), then checks `/health`. Owner steps in Czech: `docs/FREE_HOSTING.md`.

Verified on 2026-12-01 with `wrangler dev` (workerd) locally: the first alarm pass fetched live DexScreener and Jupiter data and scored tokens; viewer changes got 403, missing CSRF 403, cross-origin 403, wrong password 401, five failures locked sign-in, the owner could pause, edit the watchlist, export and restore; a second browser saw the restored account; the dashboard loaded with no page errors. One engine pass costs about 1-2 ms CPU in Node for the scoring plus JSON parsing of the provider responses; the free plan's 10 ms CPU limit was not measured on Cloudflare itself. Deployed on 2026-12-01 to https://atlas-meme-ai.kubiqq.workers.dev from the cloud session (the owner's Cloudflare token is a network secret of the `atlas-meme-ai` environment, injected by the proxy). Because the proxy also overwrites the Authorization header of Workers static-asset uploads, the dashboard is embedded in the Worker bundle (`cloud/scripts/embed-assets.mjs` writes the gitignored `src/assets.gen.js`, about 530 KiB gzipped; `src/assets.ts` serves it with static-host rules). The owner password was generated and uploaded with `wrangler deploy --secrets-file`. The Helius key is set by the owner in Settings and stored in the Durable Object outside the exported state (`PUT/DELETE /api/v1/settings/helius`, tested with `getSlot` first). The watchlist was seeded with 25 wallets from Kolscan's public daily leaderboard (positive PnL, at least 3 closed trades that day); the owner can edit it in Settings. Live checks: `/health`, the first engine pass with live DexScreener and Jupiter data, owner sign-in, and the Settings page with no page errors.

## DexScreener rate limits

Live on Cloudflare, DexScreener answered HTTP 429 (shared Worker IPs), which left the engine with no tokens and no prices for open positions. `fetchMarket` now takes a cache kept in the state (`marketCache`): discovery (profiles, boosts) runs at most every 5 minutes; token pairs are still fetched every pass, so open positions are priced every minute. After a 429 DexScreener is not called for 3 minutes. Meanwhile discovery uses Jupiter's `tokens/v2/toptrending/1h` (without stocks, stablecoins, and quote assets) and token rows come from Jupiter's token data (`usdPrice`, `liquidity`, 24h buy+sell volume, `stats24h.priceChange`, which is already percent; the same rows give the audit facts). If Jupiter fails too, Jupiter prices are applied to the last DexScreener row (at most 30 minutes old). The provider row says which source is live. Nothing is invented. Tests: `data.test.mjs`. Live on 2026-12-01: DexScreener answered 429 for several minutes; the engine switched to Jupiter token data the next pass, kept marking open positions every minute, and returned to DexScreener when it answered again.

## Self-learning strategy (browser and cloud modes)

The owner asked for a strategy that learns from its mistakes. `frontend/lib/local/learning.js` adds three parts, run after every engine pass (`cycle.ts`):

1. Shadow strategies: a champion (mirrors the live settings, including manual edits) and five challengers (seeded: smart money first, momentum, safety first, tight exits, wide exits) each paper-trade the same snapshot in their own book with their own factor weights, BUY score, and exits. Books are trimmed (120 closed positions, 60 fills, hourly equity snapshots for 8 days).
2. Daily review (every 24 hours, or "Review now"): each book is scored on 7 days, fitness = return - 0.5 x max drawdown. The live strategy moves one step (weights 0.05 before renormalization, BUY score 5, exits 20% relative) toward the best challenger only if it has 30+ closed trades, 3+ days of age, a positive return, and a fitness lead of 0.02 over the champion. The weakest challenger that had a fair chance (3+ days and 10+ trades, or 6+ days) is replaced by a mutation of the best.
3. Learning from losses: entries store their factor scores and cost. Across the live and shadow books (14 days), the correlation between each factor's entry score and the trade return moves that factor's weight by at most 10% a day, only with 30+ samples and |correlation| >= 0.1.

After a stop loss the engine does not re-enter that token for 24 hours (`stopLossCooldownHours`), in the live and shadow books: live trading on the first evening bought the same token again 15 minutes after its stop.

Never tuned: risk per trade, exposure, daily loss limit, minimum liquidity, safety >= 55, confidence >= 0.6, paper only. All parameters are clamped (weights 0.05-0.4 with a fixed total, BUY score 60-85, stop 8-30%, take profit 40-200%, trailing 10-35%). Strategy Lab, "Self-learning", shows the live parameters, the ranked shadow books, factor evidence, and every change with notes; the owner can review now, turn auto-apply off (changes are then only suggested), and revert any applied change. API: `GET/PATCH /api/v1/learning`, `POST /api/v1/learning/evaluate`, `POST /api/v1/learning/revert/{id}`.

Verified on 2026-12-01: 34 browser tests pass (12 for learning: bounds, one-step promotion, no promotion without 30 trades, suggested-only mode, revert, factor learning from losses, mutation replacement, shadows trading without touching the live book). Locally on `wrangler dev` and then live on Cloudflare: six shadow books opened paper positions on the first passes, and "Review now" recorded "no promotion" with its reasons. Results are simulated, in-sample paper results; the loop can still learn noise, which is why it moves slowly and can be reverted.

## Instant wallet alerts (Helius webhook, cloud mode)

Polling every watched wallet every 3 minutes meant the bot saw a smart-wallet buy up to 3 minutes late. In cloud mode the owner can turn on Settings, "Instant wallet alerts": the Worker creates one Helius "raw" webhook for the watchlist (`cloud/src/helius-webhook.ts`; `api-mainnet.helius-rpc.com/v0/webhooks`, falling back to `api.helius.xyz`) that posts each transaction of a watched wallet to `POST /api/v1/hooks/helius`.

- The webhook's auth header is a random secret kept in Durable Object storage (`secret:webhook`, outside the exported state) and compared in constant time; any other caller gets 401. No cookie or CSRF token is involved.
- `ingestWebhook` in `wallets.js` reads each delivered transaction with the same buy and sell rules as polling, de-duplicates by signature and mint, and writes only the `walletTracking` value to storage. A new buy pulls the next engine pass forward (at least 15 seconds after the last one), so the token is priced and scored within seconds.
- While deliveries arrive (one in the last 2 hours), polling slows to every 15 minutes as a backstop and skips transactions the webhook already delivered.
- Changing the watchlist updates the webhook's addresses. Removing or replacing the Helius key deletes or re-creates it. Each delivered transaction uses 1 Helius credit.
- API: `GET /api/v1/settings/helius` shows the webhook status; `PUT` and `DELETE /api/v1/settings/helius/webhook` (owner only) turn it on and off.

Verified on 2026-12-02: 41 browser tests pass (two new webhook tests). Live: turning it on created the Helius webhook; the first delivery arrived within a minute, 14 deliveries and 4 recorded buys in the first two minutes; a wrong auth header got 401.

## Own prediction model (cloud mode)

The owner asked for the bot's own AI model built on an open-source base. It is a LightGBM gradient-boosted tree model trained on the bot's own data, evaluated in the engine without any library.

- Dataset (`frontend/lib/local/dataset.js`, run by `cycle.ts` when a dataset is passed, which only the Worker does): every 5 minutes each token with $10,000+ liquidity is recorded with 37 features (`featuresFor`: liquidity, volume, market cap, 5m/1h/6h/24h change, 5m and 1h buys and sells, pair age, authorities, top holders, holder count, Jupiter organic score, watched-wallet buyers and sellers, regime, the signal's score, confidence, safety and factor scores, hour). DexScreener and Jupiter token rows now keep these short-term fields. Each sample is followed for 60 minutes (prices from the snapshot, plus Jupiter prices for tokens no longer listed, so rugs are labeled too) and labeled `y = 1` when the price rose 20% before it fell 15%, with returns at 5/15/30/60 minutes. Samples come from every token, bought or not.
- Storage: pending samples in `ml:pending` (at most 1,200), finished samples in one storage value per UTC hour (`ml:chunk:YYYY-MM-DDTHH`), kept 120 days. `GET /api/v1/ml/dataset` (public) lists the chunks; `?chunk=` returns one as JSONL.
- Training: `ml/train.py` (requirements in `ml/requirements.txt`) downloads the dataset, splits it by time (last 20% is the test set, with a 60-minute embargo so no label window overlaps), trains with early stopping, picks the probability threshold on the validation slice (picks must win at least break-even + 5 points, or 1.5x the base rate), reports AUC, the picks' win rate and average payoff after 3% costs on the test set, retrains on all data, exports flat JSON trees and checks that the export matches LightGBM to 1e-6. A model whose test picks do not beat costs is marked not usable (threshold 0.99) and is not uploaded without `--force-upload`. `--upload` installs it with the owner password (`ATLAS_ADMIN_PASSWORD`).
- Use (`frontend/lib/local/model.js`, `engine.js` `applyModel`, `learning.js` `runModelBook`): every signal gets the model's win chance. The model trades its own shadow book (live exits and risk limits; it buys when the chance clears the threshold and the fixed rules pass: safety >= 55, tradeable regime, not up 100%+, not AVOID); a new model version starts a fresh book. The owner can turn on the model gate, so live buys also need the model's approval; the gate can only remove buys. `GET/PUT/DELETE /api/v1/ml/model` (PUT and DELETE owner only, validated, 1.8 MB limit), `PATCH /api/v1/learning/model-gate`. Strategy Lab shows "Prediction model".

Verified on 2026-12-02: 49 browser tests pass (dataset labels, tree evaluation and missing-value rules, malformed models refused, gate blocks and allows, model shadow book). `train.py` on 8,000 synthetic rows with a planted pattern found it (test AUC 0.93), and the JavaScript evaluation matched LightGBM within 3e-16 (about 1 ms for 50 tokens). Live: the dataset recorded 69 samples in its first 15 minutes; an invalid model upload was refused. No model is installed yet: the first one needs about 3,000 labeled samples, and a model worth using needs more days of data.

## Fewer, better-timed entries and 15-second exit checks

Live on 2026-12-02, 14 of 16 closed trades hit the stop loss: the bot filled all five slots in the same minute, often at the top of a spike, and most stopped out within minutes.

- Entry pacing (`engine.js` `runEntries`): at most `maxEntriesPerCycle` (1) buy per pass, best score first, then `minMinutesBetweenEntries` (10) before the next; `maxOpenPositions` default 3 (live set to 3). Both are owner settings. Shadow books share the limits.
- Entry timing filters (`entryTimingProblem`, fixed, applied in `scoreToken` for every book): a BUY waits when the token rose more than 12% in 5 minutes or 50% in 1 hour (chasing), fell more than 5% in 5 minutes, or had more sells than buys in 5 minutes (20+ trades). Missing short-term data skips the check.
- Faster exits (cloud): the Durable Object alarm ticks every 15 seconds. Between full 60-second passes it re-prices open positions with Jupiter (one request) and runs stop loss, take profit and trailing stop on them (`runExits(..., { quiet: true })` skips tokens without a fresh price). Storage is written only when something was sold; a sale or a webhook buy runs the next full pass right away.

Verified: 51 browser tests pass (pacing, timing filters). Live: open positions were marked every 15 seconds (07:58:58, 07:59:13, 07:59:28, 07:59:43) between full passes.

## Position detail: candles, holders and token data (cloud and browser modes)

- Tapping a position opens a sheet (bottom sheet on phones) with P&L, a candlestick chart, the token's market data and why the bot bought.
- Candles: real OHLCV from GeckoTerminal (1m, 5m, 15m, 1h) with volume, entry/stop/TP lines and the bot's fills as markers. The browser fetches them directly. The Worker route `GET /api/v1/positions/{id}/candles?tf=` is the fallback, because GeckoTerminal and DexScreener often answer 429 to Cloudflare's shared IPs. When both fail, candles are built from the bot's own price marks (about one a minute) and labelled as such, without volume.
- Token data (`GET /api/v1/token-info/{mint}`): holders, top-10 share, dev share, mint and freeze authority, organic score, market cap, FDV, liquidity, pool age, DEX, 5m/1h/6h/24h activity (price, volume, buys, sells, traders, holder change), links. Sources: Jupiter tokens v2 and DexScreener (the browser retries DexScreener itself when the Worker is rate limited).
- Top 10 holders come from Helius (`getTokenLargestAccounts`, `getTokenSupply`, `getMultipleAccounts`, 3 credits), only for tokens the bot holds or tracks, cached 10 minutes. The pool account is marked; the list can include exchange accounts.

## Free plan limits (cloud mode)

The deployment meters itself against the free plans. `GET /api/v1/usage` and Settings → Free plan usage show today's use, the day's projection and the limit.

| Limit | Free plan | Measured 2026-12-02 (projected per day) |
| --- | --- | --- |
| Durable Object requests | 100,000 a day | about 35,000 (alarms 5,760, webhook deliveries about 17,000, dashboard) |
| Storage rows written | 100,000 a day | about 35,000 |
| Storage rows read | 5,000,000 a day | under 15,000 |
| Helius credits | 1,000,000 a month | about 20,000 a day, about 600,000 a month |

What keeps it under:

- A full pass writes only the state fields that changed (was every field every minute).
- In cloud mode the dashboard polls at most every 15 s, and a hidden tab or locked phone does not poll at all.
- Helius is paced: the engine may spend 900,000 credits a month, spread evenly over the days left. Wallet polling gets at most 3 times the even pace and stops when today's allowance is used (until 00:00 UTC). Webhook deliveries count against the same budget. At 95% of the month the webhook is removed and comes back by itself next month.
- Candles and DexScreener data for the detail sheet come from the viewer's browser, not the Worker.

Not metered: Worker requests for static files (the dashboard's own pages and scripts) and Durable Object duration (GB-s). Both are far below their limits at one or two viewers.

## Known limitations

- Token discovery is DexScreener's latest profile list, not a full scan of every launchpad.
- Provider observation time is the fetch time when the API does not send its own clock. Quality uses response age.
- Live wallet discovery reads one recent pair transaction on public RPC. That signer is stored without a realized PnL, so it does not become a reliable performance sample. Helius still does not download parsed wallet history.
- Social performance stays empty until posts exist and a mention has a price before and after it. The X adapter stays unavailable without `X_BEARER_TOKEN`.
- Jupiter 24h change is stored as percent (`priceChange24h * 100`). DexScreener `priceChange.h24` is already percent.
- Signal weights are the initial spec weights. They are not optimized. Most live signals stay `WAIT` because wallet and social factors are missing.
- Paper fills are estimated from the latest DexScreener price and pool liquidity with a constant-product model. There is no historical pool state, no per-token Jupiter quote (keyless rate limit is 0.5 requests/second), and no route through several pools. Latency is a fixed adverse drift, not a replay of later prices.
- Positions are marked at the stored provider price, not at the executable sell price, so unrealized PnL does not include exit slippage.
- Exits run once per cycle (60 s) on stored snapshots in the server and browser modes (cloud mode checks open positions every 15 s). A gap through the stop fills at the lower observed price.
- Live signals rarely reach `BUY` because wallet and social factors are usually missing, so few paper trades are expected without X or wallet data.
- WebSocket events are polled from the database every two seconds per connection, not pushed by the worker through Redis. That is fine for one user; many viewers would each poll.
- The e2e close-position test needs the seeded quote to be under 180 seconds old, so the seed runs right before the tests.
- Without `X_BEARER_TOKEN` or reliable wallet history, live signals cannot reach confidence 0.6, so live `BUY` signals are not expected.
- Not built: reset paper portfolio (it conflicts with the append-only ledger and needs a book-epoch design), notification preferences, backtesting, wallet clusters, holder distribution, per-wallet trade history, narrative and sentiment tracking.
- Compose runs the API and worker on the host network so outbound provider calls work when the bridge has no route. Host networking is Linux-only; Docker Desktop on macOS or Windows needs a bridge-network variant.
- One worker runs Celery beat in-process. Do not scale the worker service to more than one replica (beat would run twice); the paper cycle's advisory lock prevents double trading but collectors would duplicate requests.
- No built-in alerting. Point an external uptime monitor at `/health`.

## Not started

Nothing from the seven-phase plan. Open items are the limitations above.
