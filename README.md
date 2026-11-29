# ATLAS MEME AI

Private Solana memecoin intelligence console. Phase 1 is the foundation: a paper-only backend, a single-user dashboard, and empty slots for later phases. It does not discover tokens, score them, or place trades.

The master spec is `docs/MASTER_SPEC.md`. Phase 1 follows sections 2, 3, 13, 14, 15, 18, and the Phase 1 checklist in section 19. The eleven modules and the provider adapters exist as interfaces and report `not implemented/unavailable`. They do not return sample market data.

## Safety

- `EXECUTION_MODE` must be `paper`. Any other value prevents the API and the worker from starting. Compose sets it to `paper`.
- There is no transaction builder, signer, or order-submission client. `POST /api/v1/execution/orders` returns 403.
- Requests and environment variables that carry a private key, seed phrase, or mnemonic are refused. The process does not log those values.
- The paper ledger itself is not implemented yet.

Deployment, HTTPS, backups, and recovery are in `docs/DEPLOYMENT.md`.

## Phase 1 includes

- Next.js dashboard on port 43123, with an empty Lightweight Chart and no invented series
- FastAPI on port 8741: `/health`, `/api/v1` skeleton, WebSocket `/api/v1/ws`
- Session cookie, scrypt password check, CSRF header, and per-path rate limits
- PostgreSQL schema from spec section 13 (Alembic `0002_domain`) plus `audit_events`
- Redis and a Celery worker heartbeat
- Structured JSON logs
- GitHub Actions for backend tests, frontend lint/build, and Compose config

## Phase 2 includes

- DexScreener, Jupiter price/quote, and public Solana RPC collectors on the Celery worker. No API key.
- Helius, Birdeye, and X run only when `HELIUS_API_KEY`, `BIRDEYE_API_KEY`, or `X_BEARER_TOKEN` is set. Otherwise their status is `unavailable — needs credentials`.
- Observations land in `tokens`, `token_snapshots`, `liquidity_snapshots`, `market_events`, `wallet_transactions`, and `social_posts`.
- `GET /api/v1/tokens` and the dashboard show those stored rows. Prices are omitted when the provider did not send one.

## Still later

Wallet performance scoring, social call extraction, token risk, market regime, and signal scoring are Phase 3. The paper ledger, execution simulator, and risk engine are Phase 4. The full set of dashboard pages is Phase 5. Section 17 tests for scoring, slippage, and PnL wait until those engines exist.

## Local run (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

The API and worker use the host network so they can reach both Postgres and Redis on `127.0.0.1` and the public data providers. The Docker bridge on this environment has no outbound route.

Open [http://127.0.0.1:43123](http://127.0.0.1:43123).

Local default sign-in (development only):

- username: `atlas`
- password: `atlas-local-dev`

`ATLAS_ENV=production` refuses that password and the sample session secret.

`GET http://127.0.0.1:8741/health` returns database, Redis, and worker status. The dashboard is the authenticated view of the same state plus the unimplemented modules.

## Local run without Compose

Requires PostgreSQL and Redis.

```bash
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
cp .env.example .env
set -a && source .env && set +a
cd backend && alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8741
```

In a second shell, from `backend` with the same environment:

```bash
celery -A app.workers.celery_app:celery_app worker --beat --loglevel=INFO
```

In a third shell:

```bash
cd frontend && npm ci && npm run dev -- --port 43123
```

## Tests

```bash
cd backend && ../backend/.venv/bin/pytest
```

The suite expects `DATABASE_URL` (default `postgresql+psycopg://atlas:atlas@localhost:5432/atlas_test`) and Redis. It applies the Alembic migration.

## Hosting without a card

The target deployment is Docker Compose on a VPS you already have. A full stack (API, worker, Postgres, Redis, dashboard) needs a machine that can run containers. Oracle Cloud's always-free VM is one no-card option; a home machine works too. Vercel, Fly, and Railway do not replace the worker: Celery cannot run on the Vercel free tier.

Split hosting, still driven only by environment variables:

- Dashboard: Vercel Hobby. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` to the public API origin at build time. Because that origin is a different site, the API needs `COOKIE_SECURE=true`, `COOKIE_SAMESITE=none`, and `CORS_ORIGINS` set to the Vercel origin. Both sides must be HTTPS.
- Postgres: Neon (or any provider that gives a `postgres://` URL). The API rewrites `postgres://` and `postgresql://` to `postgresql+psycopg://`.
- Redis: Upstash or another `redis://` / `rediss://` URL. Use it for both `REDIS_URL` (broker, results, heartbeat).
- API and worker: a free VM, not Vercel. Set `ATLAS_ENV=production` and replace the sample password and `SESSION_SECRET`.

Do not put wallet keys in any of those variables. The process exits if it sees one.

## Layout

```
backend/app/api          HTTP routes
backend/app/auth.py      single-user session cookie
backend/app/execution    paper gate (refuses orders)
backend/app/providers    adapter interface and unavailable slots
backend/app/modules      module slots for later phases
backend/app/workers      Celery heartbeat
frontend                 Next.js dashboard
```

Pinned stack checked on 2026-11-29: Next.js 16.4.6, React 19.3.0, Tailwind 4.3.3, FastAPI 0.165.0, Pydantic 2.14.4, SQLAlchemy 2.1.9, Alembic 1.20.1, Celery 5.7.0, redis-py 8.2.0, psycopg 3.3.9, Uvicorn 0.55.0.
