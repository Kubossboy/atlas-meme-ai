# ATLAS MEME AI — agent guide

Read this file, `CLAUDE.md`, `docs/PROGRESS.md`, and `docs/MASTER_SPEC.md` before changing behavior. The spec is the source of truth for product scope. This file is the source of truth for what is already built.

## Purpose

ATLAS MEME AI is a private Solana memecoin intelligence console with autonomous **paper** trading. It collects market data, and later phases will score tokens and simulate trades. It must never sign or submit a real Solana transaction, and it must never ask for or store a wallet private key or seed phrase.

Current status: **Phase 2 is in place. Phase 3 has not started.**

## Safety rules

- `EXECUTION_MODE` must stay `paper`. The API and worker refuse to start otherwise. Compose hardcodes `paper`.
- Do not add a transaction builder, signer, `sendTransaction`, or live order client. `POST /api/v1/execution/orders` returns 403.
- Do not read, log, or commit wallet private keys, seed phrases, or mnemonics. Startup scans the environment and exits if it finds those names.
- Provider API keys belong only in gitignored `.env`. Never put them in code, docs, fixtures, tests, or log lines. Logging redacts `api-key=` query values and the configured provider secrets.
- Do not invent market data, prices, wallets, or social posts. If a provider fails or has no key, store nothing and report `unavailable`.
- Jupiter quote responses may contain a transaction payload. Strip it before persistence. Never submit it.
- An LLM must not bypass the risk engine. That engine does not exist yet; do not fake an approval path.

## Architecture

```
frontend/                 Next.js 16 dashboard (port 43123)
backend/app/api/          FastAPI routes. Public /health. Versioned /api/v1
backend/app/auth.py       Single-user session cookie, scrypt check, CSRF
backend/app/safety.py     Paper-only and secret-material guards
backend/app/execution/    Paper gate. Refuses orders. No ledger yet.
backend/app/modules/      Eleven spec modules. Most still report unavailable.
backend/app/providers/    Adapter HTTP client plus one module per provider
backend/app/collectors/   Celery jobs that persist observations
backend/app/workers/      Celery app and heartbeat
backend/alembic/          Migrations 0001_initial and 0002_domain
```

The API and worker use the host network so they can reach Postgres and Redis on `127.0.0.1` and the public internet. The Docker bridge in the original build environment had no outbound route. Postgres is published on `5432`, Redis on `6379`.

### Eleven modules (`backend/app/modules/catalog.py`)

| id | Spec name | Status after Phase 2 |
| --- | --- | --- |
| data_collection | Data Collection Engine | live once snapshots exist |
| token_discovery | Token Discovery Engine | live once snapshots exist |
| smart_wallet_intelligence | Smart Wallet Intelligence | unavailable (no scoring) |
| social_intelligence | X / Social Intelligence | unavailable (no call extraction) |
| onchain_analytics | On-chain Analytics | unavailable |
| ai_decision | AI Decision Engine | unavailable |
| risk_management | Risk Management Engine | unavailable |
| paper_execution | Paper Trading Execution Engine | gate only; ledger unavailable |
| portfolio_analytics | Portfolio and Performance Analytics | unavailable |
| web_dashboard | Web Dashboard | shell only; full pages are Phase 5 |
| monitoring | Monitoring and Administration | health, logs, provider status |

### Provider adapters (`backend/app/providers/`)

| id | Module | Key | Behavior |
| --- | --- | --- | --- |
| dexscreener | `dexscreener.py` | none | Latest Solana token profiles, then pair data. |
| jupiter | `jupiter.py` | optional `JUPITER_API_KEY` | Price v3 and a SOL→USDC quote. Transaction field is discarded. |
| solana_rpc | `solana_rpc.py` | none | `getHealth`, plus `getSignaturesForAddress` when `WATCHED_WALLETS` is set. |
| helius | `keyed.py` | `HELIUS_API_KEY` | `getHealth` only (1 credit). No enhanced-transaction polling. |
| birdeye | `keyed.py` | `BIRDEYE_API_KEY` | SOL price when a key is set. |
| x | `keyed.py` | `X_BEARER_TOKEN` | Recent search when a bearer token is set. |

Shared HTTP rules are in `providers/http.py`: timeout, retries, exponential backoff, Redis rate limit, JSON validation, and scrubbing of transaction fields. Quality is `live` (response age ≤ 45s), `delayed`, `stale` (> 300s), or `unavailable`.

Collectors in `collectors/jobs.py` run from Celery beat: DexScreener and Jupiter every 90s, Solana RPC every 120s, keyed providers every 300s. Rows go through `collectors/store.py` into the section 13 tables. Duplicate snapshots for the same provider, source id, and token inside 45 seconds are skipped.

## Conventions

- Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.1, Alembic. Settings come from `app/config.py` and the environment. Do not hardcode secrets.
- New provider behavior goes behind an adapter. Do not call a vendor SDK from a trading or scoring module.
- Persist only fields the provider actually returned. Use `null` for missing prices. Do not substitute zero.
- Alembic revisions are additive. Do not edit `0001_initial` or `0002_domain` after they have shipped.
- API routes live under `/api/v1`. State-changing requests need the CSRF cookie and `X-CSRF-Token`.
- Frontend is Next.js App Router, TypeScript, Tailwind 4, shadcn/ui. Dashboard data comes from `/api/v1/system/status` and `/api/v1/tokens`.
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
```

Pytest clears provider API keys in `tests/conftest.py` so a developer's `.env` cannot leak into tests or change the credential-gate cases. It creates or upgrades the database named by `DATABASE_URL` (default `atlas_test` on localhost).

## Next work

Follow `docs/MASTER_SPEC.md` section 19. Do one phase at a time. After each phase: run tests, fix failures, and update `docs/PROGRESS.md`.

### Phase 3 — Intelligence (next)

Spec sections 5, 6, 7, 8, and 9. Do not open paper positions.

- Wallet performance from stored `wallet_transactions`. Mark attribution `uncertain` unless a swap is explicit. Do not treat transfers as buys or sells.
- Social call extraction from stored `social_posts`: ticker plus mint when present. Never score a ticker alone.
- Token risk from mint/freeze authority and concentration when the chain data actually contains those fields.
- Market regime from SOL price and collected liquidity. It must be able to say no-trade.
- Signal scores with the initial weights in spec section 9, stored in `trading_signals` and `signal_evidence`, with the strategy version. No execution.

### Phase 4 — Paper trading

Spec section 10. Still no live signing.

- Decimal ledger, idempotent orders, realistic fills (slippage, fees, stale-data refusal).
- Stop, take-profit, trailing stop, and the default risk limits in section 10.
- Restart must not duplicate positions or reset the book.
- `paper_execution` stays incapable of submitting a chain transaction.

### Phase 5 — Dashboard

Spec section 12. Every control must call the API. Build the listed pages only against real endpoints. Empty states stay empty.

### Phase 6 — Testing

Spec section 17. Add the financial correctness tests before calling the ledger done. Do not use fabricated profitability as evidence.

### Phase 7 — Deployment

Spec section 18 and `docs/DEPLOYMENT.md`. Tighten the Compose file, CI, backup, and restore steps. Do not put secrets in CI logs.
