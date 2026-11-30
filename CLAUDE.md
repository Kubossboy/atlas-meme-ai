# ATLAS MEME AI — Claude guide

This repository is the whole handoff. Do not assume a previous chat. Read, in order:

1. `AGENTS.md` — architecture, conventions, commands, and safety rules.
2. `docs/PROGRESS.md` — what Phases 1 and 2 delivered, test results, and limitations.
3. `docs/MASTER_SPEC.md` — product source of truth. Section 19 is the phase plan.
4. `docs/DEPLOYMENT.md` — VPS, TLS, backup, and restore.
5. `.env.example` — every environment variable and where optional keys come from.

## What this is

A private Solana memecoin intelligence app with paper trading only. Phase 2 data collection is running. Phase 3 has not started.

## Safety (do not weaken these)

- Paper only. `EXECUTION_MODE` must be `paper`. There is no signer and no `sendTransaction` path. `POST /api/v1/execution/orders` returns 403.
- Never request, store, log, or commit a wallet private key or seed phrase.
- Provider keys live only in gitignored `.env`. Logging redacts `api-key=` values.
- Never fabricate prices, tokens, wallets, or posts. Missing data stays null and the provider status stays `unavailable`.
- Do not persist or submit Jupiter transaction payloads.

## Where code lives

- `frontend/` — Next.js dashboard on port 43123.
- `backend/app/api/v1.py` — REST API.
- `backend/app/providers/` — DexScreener, Jupiter, public Solana RPC, Helius, Birdeye, X.
- `backend/app/collectors/` — Celery jobs and Postgres persistence.
- `backend/app/modules/catalog.py` — the eleven spec modules.
- `backend/alembic/versions/` — schema. Add a new revision; do not rewrite shipped ones.

## Run and test

```bash
cp .env.example .env
docker compose up --build
cd backend && .venv/bin/pytest
cd frontend && npm run lint && npm run build
```

Dashboard: http://127.0.0.1:43123 (`atlas` / `atlas-local-dev` in development). Health: http://127.0.0.1:8741/health.

## Next step

Implement **Phase 3 — Intelligence** from `docs/MASTER_SPEC.md` (sections 5, 6, 7, 8, and 9) and the checklist in `AGENTS.md`. Do not start paper execution (Phase 4) in the same change. When the phase is done, update `docs/PROGRESS.md`.

Phases 4 through 7 remain: paper ledger and risk engine, full dashboard, financial and recovery tests, then deployment hardening. Details are in `AGENTS.md` and spec section 19.
