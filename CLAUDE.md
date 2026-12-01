# ATLAS MEME AI — Claude guide

This repository is the whole handoff. Do not assume a previous chat. Read, in order:

1. `AGENTS.md` — architecture, conventions, commands, and safety rules.
2. `docs/PROGRESS.md` — what Phases 1 through 6 delivered, test results, and limitations.
3. `docs/MASTER_SPEC.md` — product source of truth. Section 19 is the phase plan.
4. `docs/DEPLOYMENT.md` — VPS, TLS, backup, and restore.
5. `.env.example` — every environment variable and where optional keys come from.

## What this is

A private Solana memecoin intelligence app with paper trading only. Scoring, the paper ledger and simulator, the twelve-page dashboard, and the section 17 test suites are in place. Phase 7 (deployment hardening) is next.

## Safety (do not weaken these)

- Paper only. `EXECUTION_MODE` must be `paper`. There is no signer and no `sendTransaction` path. `POST /api/v1/execution/orders` returns 403.
- Never request, store, log, or commit a wallet private key or seed phrase.
- Provider keys live only in gitignored `.env`. Logging redacts `api-key=` values.
- Never fabricate prices, tokens, wallets, or posts. Missing data stays null and the provider status stays `unavailable`.
- Do not persist or submit Jupiter transaction payloads.
- Never reset the paper book. The starting deposit is written once; history is append-only.

## Where code lives

- `frontend/` — Next.js dashboard on port 43123: `app/<route>/page.tsx`, `components/atlas/`, `lib/use-api.ts`.
- `backend/app/api/v1.py`, `backend/app/api/dashboard.py` — REST API.
- `backend/app/providers/` — DexScreener, Jupiter, public Solana RPC, Helius, Birdeye, X.
- `backend/app/intelligence/` — wallet performance, token risk, market regime, social extraction, signal scores.
- `backend/app/collectors/` — Celery jobs and Postgres persistence.
- `backend/app/paper/` — paper ledger, execution simulator, risk limits, exits, and the 60-second cycle.
- `backend/app/modules/catalog.py` — the eleven spec modules.
- `backend/alembic/versions/` — schema. Add a new revision; do not rewrite shipped ones.

## Run and test

```bash
cp .env.example .env
docker compose up --build
cd backend && .venv/bin/pytest
cd frontend && npm run lint && npm run build
cd frontend && npm run e2e   # needs a seeded e2e stack, see AGENTS.md
```

Dashboard: http://127.0.0.1:43123 (`atlas` / `atlas-local-dev` in development). Health: http://127.0.0.1:8741/health.

## Next step

Implement **Phase 7 — Deployment** from `docs/MASTER_SPEC.md` section 18 and `docs/DEPLOYMENT.md`: tighten the Compose file, CI, backup, and restore steps. Do not put secrets in CI logs. When the phase is done, update `docs/PROGRESS.md`.

Note: the bot trades only when the `multi-signal` strategy is enabled in Strategy Lab, and live signals rarely reach `BUY` without X or wallet data (confidence 0.55 < 0.6). See `docs/PROGRESS.md`.
