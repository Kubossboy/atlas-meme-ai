# ATLAS MEME AI — agent guide

Read this file, `CLAUDE.md`, `docs/PROGRESS.md`, and `docs/MASTER_SPEC.md` before changing behavior. The spec is the source of truth for product scope. This file is the source of truth for what is already built.

## Purpose

ATLAS MEME AI is a private Solana memecoin intelligence console with autonomous **paper** trading. It collects market data, scores tokens from stored observations, and later phases will simulate trades. It must never sign or submit a real Solana transaction, and it must never ask for or store a wallet private key or seed phrase.

Current status: **All seven phases are in place.** Open work is in `docs/PROGRESS.md` under Known limitations.

## Safety rules

- `EXECUTION_MODE` must stay `paper`. The API and worker refuse to start otherwise. Compose hardcodes `paper`.
- Do not add a transaction builder, signer, `sendTransaction`, or live order client. `POST /api/v1/execution/orders` returns 403.
- Do not read, log, or commit wallet private keys, seed phrases, or mnemonics. Startup scans the environment and exits if it finds those names.
- Provider API keys belong only in gitignored `.env`. Never put them in code, docs, fixtures, tests, or log lines. Logging redacts `api-key=` query values and the configured provider secrets.
- Do not invent market data, prices, wallets, or social posts. If a provider fails or has no key, store nothing and report `unavailable`.
- Jupiter quote responses may contain a transaction payload. Strip it before persistence. Never submit it.
- An LLM must not bypass the risk checks. Phase 3 stores a safety breakdown and can return `AVOID` or `WAIT`. It does not approve or place an order.

## Architecture

```
frontend/                 Next.js 16 dashboard (port 43123). Pages in app/<route>/page.tsx,
                          shell and widgets in components/atlas/, polling hook lib/use-api.ts.
                          lib/local/: engine, api-core.ts (/api/v1 routes) and cycle.ts shared by
                          browser mode (GitHub Pages) and cloud mode
cloud/                    Cloudflare Worker + Durable Object: shared deployment, owner sign-in,
                          minute alarm; deployed by .github/workflows/cloud.yml
backend/app/api/          FastAPI routes. Public /health. Versioned /api/v1 (v1.py, dashboard.py)
backend/app/auth.py       Single-user session cookie, scrypt check, CSRF
backend/app/safety.py     Paper-only and secret-material guards
backend/app/execution/    Paper gate. Refuses live orders. No signer.
backend/app/paper/        Ledger, execution simulator, risk limits, exits, cycle
backend/app/intelligence/  Wallet, risk, regime, social extraction, and signal scores
backend/app/modules/      Eleven spec modules. Paper execution and portfolio stay unavailable.
backend/app/providers/    Adapter HTTP client plus one module per provider
backend/app/collectors/   Celery jobs that persist observations
backend/app/workers/      Celery app and heartbeat
backend/alembic/          Migrations 0001_initial, 0002_domain, 0003_paper_ledger
scripts/                  backup.sh, restore.sh
deploy/                   Caddyfile (host HTTPS), Caddyfile.local (Compose proxy on :8080)
```

The API and worker use the host network so they can reach Postgres and Redis on `127.0.0.1` and the public internet. The Docker bridge in the original build environment had no outbound route. Postgres is published on `5432`, Redis on `6379`.

### Eleven modules (`backend/app/modules/catalog.py`)

| id | Spec name | Status after Phase 5 |
| --- | --- | --- |
| data_collection | Data Collection Engine | live once snapshots exist |
| token_discovery | Token Discovery Engine | live once snapshots exist |
| smart_wallet_intelligence | Smart Wallet Intelligence | live once a performance row exists |
| social_intelligence | X / Social Intelligence | live once posts are stored; otherwise needs `X_BEARER_TOKEN` |
| onchain_analytics | On-chain Analytics | live once a public-RPC mint check is stored |
| ai_decision | AI Decision Engine | live once a signal is stored |
| risk_management | Risk Management Engine | safety breakdown per signal; entry limits and exits in `app/paper` |
| paper_execution | Paper Trading Execution Engine | live once a portfolio snapshot exists |
| portfolio_analytics | Portfolio and Performance Analytics | live once a portfolio snapshot exists |
| web_dashboard | Web Dashboard | twelve section 12 pages against real endpoints |
| monitoring | Monitoring and Administration | health, logs, provider status |

### Provider adapters (`backend/app/providers/`)

| id | Module | Key | Behavior |
| --- | --- | --- | --- |
| dexscreener | `dexscreener.py` | none | Latest Solana token profiles, then pair data. |
| jupiter | `jupiter.py` | optional `JUPITER_API_KEY` | Price v3 and a SOL→USDC quote. Transaction field is discarded. |
| solana_rpc | `solana_rpc.py` | none | `getHealth`, signatures, mint account info, and one parsed transaction for a signer. |
| helius | `keyed.py` | `HELIUS_API_KEY` | `getHealth` only (1 credit). No enhanced-transaction polling. |
| birdeye | `keyed.py` | `BIRDEYE_API_KEY` | SOL price when a key is set. |
| x | `keyed.py` | `X_BEARER_TOKEN` | Recent search when a bearer token is set. |

Shared HTTP rules are in `providers/http.py`: timeout, retries, exponential backoff, Redis rate limit, JSON validation, and scrubbing of transaction fields. Quality is `live` (response age ≤ 45s), `delayed`, `stale` (> 300s), or `unavailable`.

Collectors in `collectors/jobs.py` run from Celery beat: DexScreener and Jupiter every 90s, Solana RPC every 120s, keyed providers and the intelligence job every 300s. The intelligence job uses public RPC, not Helius credits. Rows go through `collectors/store.py` into the section 13 tables. Duplicate snapshots for the same provider, source id, and token inside 45 seconds are skipped. Identical signal scores inside 20 minutes are not written again.

Scoring lives in `backend/app/intelligence/`. Wallet realized PnL uses only rows with `attribution_status=swap` and an explicit `realized_pnl_usd`. Uncertain rows are counted and excluded. Classifications are the neutral labels from spec section 5. A ticker without a contract address does not become a social call. A missing factor is omitted and the remaining weights are renormalized. The market regime can return `NO TRADE`, which blocks `BUY`. The strategy row `multi-signal` stays disabled. Scoring itself writes no paper order.

Paper trading lives in `backend/app/paper/` and runs as Celery task `atlas.paper.cycle` every 60 seconds under a Postgres advisory lock. Cash is the sum of `paper_ledger_entries`; the $500 deposit is written once with key `initial_deposit` and must never be rewritten or reset. Round USD amounts and quantities to 12 decimals and prices to 18 where they are created (`usd()` and `px()` in `simulator.py`) so stored rows reconcile exactly. Entry orders use key `entry:signal:{id}`; a partial unique index allows one open position per token. Bot `running` enters and exits, `paused` exits only, `stopped` only marks. BUY signals of a disabled strategy are skipped; `multi-signal` starts disabled. Settings are `user_settings` key `paper_trading`, validated by `PaperConfig`.

## Conventions

- Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.1, Alembic. Settings come from `app/config.py` and the environment. Do not hardcode secrets.
- New provider behavior goes behind an adapter. Do not call a vendor SDK from a trading or scoring module.
- Persist only fields the provider actually returned. Use `null` for missing prices. Do not substitute zero.
- Alembic revisions are additive. Do not edit `0001_initial` or `0002_domain` after they have shipped.
- API routes live under `/api/v1`. State-changing requests need the CSRF cookie and `X-CSRF-Token`.
- Frontend is Next.js App Router, TypeScript, Tailwind 4, shadcn/ui. Every page reads the API through `useApi` and changes state only through `mutate` (server-side, CSRF). No button may change frontend state alone. Keep empty states honest. `lightweight-charts` cannot parse the oklch/lab theme colors; pass hex or rgb. The dashboard calls PUT and PATCH, so CORS must allow them.
- Tests belong in `backend/tests`. Use recorded JSON fixtures for parsers. A live smoke test may call public endpoints; it must not print secrets.
- Logs are JSON. Run `configure_logging` so redaction stays on.

## Run

```bash
cp .env.example .env
# optional: fill HELIUS_API_KEY and the other blanks
docker compose up --build
```

Dashboard: http://127.0.0.1:43123  
Health: http://127.0.0.1:8741/health  
OpenAPI: http://127.0.0.1:8741/docs  

Development sign-in is `atlas` / `atlas-local-dev`. `ATLAS_ENV=production` rejects that password and the sample session secret.

Without Compose, from a machine with Postgres and Redis:

```bash
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
set -a && source .env && set +a
cd backend && alembic upgrade head
uvicorn app.main:app --host 0.0.0.0 --port 8741
celery -A app.workers.celery_app:celery_app worker --beat --loglevel=INFO
```

In another shell: `cd frontend && npm ci && npm run dev -- --port 43123`.

## Test

```bash
cd backend && .venv/bin/pytest
cd frontend && npm run lint && npm run build
docker compose config
# End to end, against an empty database whose name contains "e2e":
cd backend && DATABASE_URL=postgresql+psycopg://atlas:atlas@localhost:5432/atlas_e2e .venv/bin/alembic upgrade head
cd backend && DATABASE_URL=postgresql+psycopg://atlas:atlas@localhost:5432/atlas_e2e .venv/bin/python -m tests.e2e_seed
# start the API on 8741 and `npx next start -p 43123` with that DATABASE_URL, then:
cd frontend && npm run e2e
```

Pytest clears provider API keys in `tests/conftest.py` so a developer's `.env` cannot leak into tests or change the credential-gate cases. It creates or upgrades the database named by `DATABASE_URL` (default `atlas_test` on localhost).

## Next work

Follow `docs/MASTER_SPEC.md` section 19. Do one phase at a time. After each phase: run tests, fix failures, and update `docs/PROGRESS.md`.

### Phase 3 — Intelligence (done)

Spec sections 5, 6, 7, 8, and 9. Signals are stored and explained. They are not executed.

### Phase 4 — Paper trading (done)

Spec section 10. Still no live signing.

- Decimal ledger, idempotent orders, realistic fills (slippage, fees, stale-data refusal).
- Stop, take-profit, trailing stop, and the default risk limits in section 10.
- Restart must not duplicate positions or reset the book.
- `paper_execution` stays incapable of submitting a chain transaction.

### Phase 5 — Dashboard (done)

Spec section 12. Every control must call the API. Build the listed pages only against real endpoints. Empty states stay empty. The portfolio, positions, trades, orders, risk events, and paper settings endpoints from Phase 4 have no UI yet; the settings form must use `PUT /api/v1/paper/settings` and show its 422 field errors.

### Phase 6 — Testing (done)

Spec section 17. Backend: `tests/test_paper.py` (ledger and fills), `tests/test_dashboard.py`, `tests/test_ws.py`, `tests/test_reliability.py`. Browser: `frontend/e2e/dashboard.test.mjs` via `npm run e2e` against a stack seeded with `python -m tests.e2e_seed` (seed right before the run; the close test needs a quote under 180 s old). Keep Playwright pinned to the version installed in the build image.

### Phase 7 — Deployment (done)

Spec section 18, `docs/DEPLOYMENT.md`, and the Czech free-hosting guide `docs/FREE_HOSTING.md`. The Compose `proxy` service is the single entry point (`127.0.0.1:8080`); the dashboard image is built same-origin (empty `NEXT_PUBLIC_*`), and Cloudflare Tunnel profiles `quick-tunnel` and `tunnel` point at the proxy. Ports bind to 127.0.0.1; keep it that way (Docker bypasses ufw). Back up with `scripts/backup.sh`, restore with `scripts/restore.sh`, check the book with `python -m app.paper.check`. Retention runs daily and never deletes trading records. CI builds and runs the Compose stack. Do not put secrets in CI logs.
