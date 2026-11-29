# Deployment

ATLAS MEME AI runs continuously on a VPS with Docker Compose. GitHub Actions runs tests. It is not the trading runtime.

## VPS

1. Install Docker Engine and the Compose plugin.
2. Clone the repository and check out the release you intend to run.
3. `cp .env.example .env`
4. Set `ATLAS_ENV=production`, a unique `DASHBOARD_PASSWORD` of at least 8 characters, and a unique `SESSION_SECRET` of at least 16 characters. The process refuses the local sample values in production.
5. Leave `EXECUTION_MODE=paper`. Any other value prevents startup.
6. Do not put a wallet private key, seed phrase, or mnemonic in the environment. The process exits if it sees one.
7. `docker compose up --build -d`

The API and worker reach Postgres and Redis through `host.docker.internal`, which is mapped to the host gateway. Published ports are `5432`, `6379`, `8741`, and `43123`. On a locked-down host, restrict `5432` and `6379` to localhost in your firewall.

`restart: unless-stopped` brings the API, worker, Postgres, and Redis back after a reboot. A worker restart does not wipe the database.

## HTTPS and reverse proxy

Terminate TLS on the VPS. Caddy is a small option:

```caddy
example.com {
    reverse_proxy /api/* 127.0.0.1:8741
    reverse_proxy /ws/* 127.0.0.1:8741
    reverse_proxy /health 127.0.0.1:8741
    reverse_proxy 127.0.0.1:43123
}
```

Point DNS at the VPS and let Caddy obtain a certificate. Then set:

- `COOKIE_SECURE=true`
- `COOKIE_SAMESITE=lax` when the site is one origin, or `none` when the dashboard is on another HTTPS origin
- `CORS_ORIGINS` to the exact `https://` origin of the dashboard
- Rebuild the frontend with `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` set to that public API (`https://` and `wss://`)

Do not expose the dashboard without authentication. The default account is single-user.

## Split free hosting

The dashboard can be built on Vercel. Set the same public API URLs at build time. Postgres can be a Neon `postgres://` URL and Redis an Upstash `rediss://` URL; the API rewrites `postgres://` to the psycopg driver. The API and the Celery worker still need a machine that stays up. Vercel cannot host the worker.

## Backup

From the VPS, with the stack running:

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U atlas -d atlas > "backups/atlas-$(date -u +%Y%m%dT%H%M%SZ).sql"
```

Copy the dump off the VPS. Postgres data also lives in the `pgdata` volume. A volume snapshot is not a substitute for a logical dump if you need to move versions.

Redis holds the worker heartbeat and rate-limit counters. It is not the ledger. Losing Redis does not reset paper records, because those records live in Postgres and are empty until a later phase fills them.

## Recovery

1. Stop the stack: `docker compose stop`
2. Restore into an empty database:

```bash
docker compose up -d postgres
docker compose exec -T postgres psql -U atlas -d atlas < backups/atlas-TIMESTAMP.sql
```

3. `docker compose up -d`

Alembic will not reapply migrations that are already recorded in `alembic_version`. If you restore a dump, restore the schema and data together. Do not drop the volume and then also replay a dump on top of a newly migrated empty database unless you know the dump includes the schema.

If the API or worker container is unhealthy, `docker compose logs backend` and `docker compose logs worker` show the structured logs. `GET /health` reports database, Redis, and worker heartbeat without authentication.

## Retention

Snapshot and log retention periods are defined in `backend/app/retention.py`. Phase 1 does not delete rows. Trade and portfolio tables are marked indefinite so a later execution engine cannot lose its audit trail by default.
