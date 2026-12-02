# ATLAS MEME AI

Private Solana memecoin intelligence console. It collects market data, scores tokens from those observations, and simulates paper trades from the resulting signals. Trading is **paper only**. There is no wallet signer.

The product spec is [`docs/MASTER_SPEC.md`](docs/MASTER_SPEC.md). What is already built is [`docs/PROGRESS.md`](docs/PROGRESS.md). People and agents continuing the work should read [`AGENTS.md`](AGENTS.md) or [`CLAUDE.md`](CLAUDE.md) first.

**Status: all seven phases complete. Paper trading only; there is no live trading path.**

## Browser dashboard (no server)

**https://kubossboy.github.io/atlas-meme-ai/** is the full twelve-page dashboard, built in browser mode: the paper engine runs in the visitor's browser every minute while the page is open, so nothing has to be installed. Install it on a phone with "Add to Home Screen".

- The pages are the same Next.js app. `NEXT_PUBLIC_ATLAS_MODE=browser` routes `/api/v1` calls to `frontend/lib/local/server.ts`, which answers in the backend's shapes from `frontend/lib/local/engine.js` (simulator, risk limits, exits, regime, safety; tested in `engine.test.mjs`) and `data.js` (DexScreener, Jupiter price and token audit).
- Factors: momentum, safety, market regime, and trading activity (volume ÷ liquidity) instead of the server's wallet and X factors. The BUY rule is unchanged.
- **Limits:** it trades only while a tab is open; the account lives in that browser (backup and restore in Settings); wallet and X pages show "needs the server version".
- `.github/workflows/pages.yml` builds and publishes it to `gh-pages` from `main`.

The server version below runs 24/7.

## Quick start

Requirements: Docker with Compose, and a free outbound network path for the API container.

```bash
cp .env.example .env
docker compose up --build
```

- Dashboard: http://127.0.0.1:8080 (with Docker Compose; `npm run dev` serves it on http://127.0.0.1:43123)
- API health: http://127.0.0.1:8741/health
- OpenAPI: http://127.0.0.1:8741/docs

Development sign-in:

- username: `atlas`
- password: `atlas-local-dev`

Set `ATLAS_ENV=production` only after you replace `DASHBOARD_PASSWORD` and `SESSION_SECRET`. Production refuses the samples above.

Optional keys go in `.env` only. See `.env.example` for Helius, Birdeye, X, and Jupiter, including where the free credentials come from. Leave a key blank and that adapter stays `unavailable — needs credentials`.

The API and worker use the host network and talk to Postgres and Redis at `127.0.0.1`. Compose sets `EXECUTION_MODE=paper`.

## Safety

- Any `EXECUTION_MODE` other than `paper` stops the API and the worker.
- `POST /api/v1/execution/orders` returns 403. There is no transaction signer.
- Do not put a wallet private key, seed phrase, or mnemonic in `.env` or in the repo. Startup exits if it sees one.
- `.env` is gitignored. Logs redact `api-key=` query values.

## Tests

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
# Postgres database atlas_test and Redis must be reachable. See tests/conftest.py.
.venv/bin/pytest

cd ../frontend
npm ci
npm run lint
npm run build
```

End-to-end browser tests: `cd frontend && npm run e2e` against a running stack seeded with `python -m tests.e2e_seed` (see `AGENTS.md`). CI runs them in the `e2e` job.

Pytest forces provider API keys to empty so a local `.env` cannot change the credential tests or leak into output. One test calls the public DexScreener, Jupiter, and Solana RPC endpoints.

## Without Docker

Start PostgreSQL and Redis, then:

```bash
cp .env.example .env
set -a && source .env && set +a
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
cd backend && alembic upgrade head
uvicorn app.main:app --host 0.0.0.0 --port 8741
```

Second shell, same environment, from `backend`:

```bash
celery -A app.workers.celery_app:celery_app worker --beat --loglevel=INFO
```

Third shell:

```bash
cd frontend && npm ci && npm run dev -- --port 43123
```

## What you get today

Phase 1: auth, schema, health, paper gate, module stubs, Compose, CI.  
Phase 2: live DexScreener, Jupiter, and public RPC collection; Helius `getHealth` when a key is set; Birdeye and X when their keys are set.  
Phase 3: wallet performance, token risk, market regime, social-call extraction from real posts, and explainable signal scores. The dashboard shows them. Signals are not orders.

Phase 4: a $500 paper ledger with simulated fills (price impact, slippage, fees, partial and failed fills), risk-based sizing and limits, stop loss, take profit, trailing stop, and restart-safe idempotency. Start it with `POST /api/v1/system/start`; tune it with `PUT /api/v1/paper/settings`.

Phase 5: a twelve-page dashboard (overview, token scanner, wallets, traders, X, AI decisions, paper trades, portfolio, performance, strategy lab, logs, settings). Every control calls the API.

### Let the bot trade (paper)

1. Sign in and open **Strategy Lab**. Enable `multi-signal` (it starts disabled).
2. Press **Start** on the Overview or Settings page.
3. Tune limits in **Settings → Risk parameters**.

Without `X_BEARER_TOKEN` or wallet history, live signals rarely reach `BUY`, because only three of five factors are available. See `docs/PROGRESS.md`.

## Deploy

**Free, as a website and phone app:** [`docs/FREE_HOSTING.md`](docs/FREE_HOSTING.md) (Czech, step by step: Oracle Cloud Always Free or your own PC, Cloudflare Tunnel, install on the phone home screen).


VPS, HTTPS (Caddy, `deploy/Caddyfile`), monitoring, backup (`scripts/backup.sh`), and restore (`scripts/restore.sh`): [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). All published ports bind to `127.0.0.1`. Celery does not run on the Vercel free tier. The dashboard can. The worker needs a machine that stays up.

Pinned on 2026-11-29: Next.js 16.4.6, React 19.3.0, Tailwind 4.3.3, FastAPI 0.165.0, Pydantic 2.14.4, SQLAlchemy 2.1.9, Alembic 1.20.1, Celery 5.7.0, redis-py 8.2.0, psycopg 3.3.9, Uvicorn 0.55.0.
