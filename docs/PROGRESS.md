# Progress

Master spec: `docs/MASTER_SPEC.md`. Agent guide: `AGENTS.md`.

Status on 2026-11-30: **Phase 2 complete. Phase 3 not started.**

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

Tests, last full run: **17 passed** (`cd backend && .venv/bin/pytest`), including fixture parsers, retries, dedup, the credential gate, log redaction, and one live smoke call to public RPC, DexScreener, and Jupiter. Frontend `npm run lint` and `npm run build` passed. Compose came up healthy and Helius `provider_status` read `live|getHealth ok`.

## Known limitations

- Token discovery is DexScreener's latest profile list, not a full scan of every launchpad.
- Provider observation time is the fetch time when the API does not send its own clock. Quality uses response age.
- No wallet is watched unless `WATCHED_WALLETS` is set. Helius does not download parsed wallet history.
- Social posts are stored only with an X bearer token, and they are not turned into calls.
- Scoring, risk, and the paper ledger are not implemented. Portfolio cash and equity are null.
- The dashboard is one operations page, not the section 12 page set.
- Retention periods are documented in `backend/app/retention.py` and are not enforced.
- Compose runs the API and worker on the host network so outbound provider calls work when the bridge has no route.
- Section 17 tests for scoring, slippage, fees, and PnL do not exist yet.

## Not started

Phase 3 intelligence, Phase 4 paper trading, Phase 5 full dashboard, Phase 6 financial and recovery tests, Phase 7 deployment hardening beyond the current Compose file and `docs/DEPLOYMENT.md`.
