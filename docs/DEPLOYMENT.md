# Deployment

Free setup in Czech, step by step (Oracle Cloud Always Free or your own PC, Cloudflare Tunnel, phone app): [`FREE_HOSTING.md`](FREE_HOSTING.md).

ATLAS MEME AI runs 24/7 on one VPS with Docker Compose. GitHub Actions only tests and builds; it is not the trading runtime. Paper trading only: nothing here can sign or submit a Solana transaction.

## What runs

| Service | Role | Listens on (host) | Restart |
| --- | --- | --- | --- |
| `postgres` | All durable state, including the paper ledger (`pgdata` volume) | `127.0.0.1:5432` | unless-stopped |
| `redis` | Celery broker, worker heartbeat, rate-limit counters (no durable state) | `127.0.0.1:6379` | unless-stopped |
| `backend` | FastAPI; applies Alembic migrations on start | `${API_BIND_HOST:-127.0.0.1}:8741` | unless-stopped |
| `worker` | Celery worker + beat: collectors, scoring, paper cycle (60 s), retention (daily) | none | unless-stopped |
| `frontend` | Next.js dashboard | `${DASHBOARD_BIND_HOST:-127.0.0.1}:43123` | unless-stopped |
| `proxy` | Caddy, single entry point: dashboard + API on one origin (`deploy/Caddyfile.local`) | `${PROXY_BIND_HOST:-127.0.0.1}:8080` | unless-stopped |
| `tunnel-quick` (profile `quick-tunnel`) | Cloudflare quick tunnel to the proxy, random `trycloudflare.com` HTTPS address | none | unless-stopped |
| `tunnel` (profile `tunnel`) | Cloudflare named tunnel to the proxy (`CLOUDFLARE_TUNNEL_TOKEN`) | none | unless-stopped |

Every port binds to `127.0.0.1` by default. **Docker-published ports bypass `ufw`**, so a `0.0.0.0` binding would put Postgres and Redis on the internet. Open the dashboard at `http://127.0.0.1:8080` (the proxy). Remote access goes through Cloudflare Tunnel (no open ports) or Caddy with TLS on the host.

The dashboard is built with empty `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_WS_URL`, so it calls the API on its own origin. The API accepts a browser `Origin` that is either in `CORS_ORIGINS` or equal to the request's own host, so a tunnel address works without extra configuration.

`backend` and `worker` use host networking (the original build host had no outbound route from the Docker bridge). They reach Postgres and Redis on `127.0.0.1`.

All containers have health checks and rotate their logs (10 MB × 5). The worker gets 60 seconds to finish a running paper cycle on shutdown.

## Requirements

- A VPS with 2 vCPU, 2 GB RAM, and 20 GB disk is enough for one user. Ubuntu 24.04 or Debian 12.
- Docker Engine with the Compose plugin: <https://docs.docker.com/engine/install/>.
- A domain name pointing at the VPS (an `A` record) for HTTPS.
- Outbound HTTPS to `api.dexscreener.com`, `api.jup.ag`, and your Solana RPC (default `api.mainnet-beta.solana.com`). Optional: `mainnet.helius-rpc.com`, `public-api.birdeye.so`, `api.x.com`.

## First install

```bash
sudo apt-get update && sudo apt-get install -y git curl
# Docker: follow https://docs.docker.com/engine/install/ubuntu/
sudo usermod -aG docker "$USER"   # log out and back in

git clone https://github.com/<you>/atlas-meme-ai.git /srv/atlas-meme-ai
cd /srv/atlas-meme-ai
git checkout <release tag or branch>
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

```dotenv
ATLAS_ENV=production
EXECUTION_MODE=paper                       # any other value stops the API and worker
DASHBOARD_USERNAME=<your name>
DASHBOARD_PASSWORD=<long unique password>
SESSION_SECRET=<output of: openssl rand -hex 32>
POSTGRES_PASSWORD=<output of: openssl rand -hex 24>

# HTTPS through Cloudflare Tunnel or Caddy on one domain
COOKIE_SECURE=true
COOKIE_SAMESITE=lax
CORS_ORIGINS=https://atlas.example.com
NEXT_PUBLIC_API_URL=                       # empty: same origin
NEXT_PUBLIC_WS_URL=

# Optional provider keys (see comments in .env.example)
HELIUS_API_KEY=
X_BEARER_TOKEN=
```

Production refuses to start with the sample dashboard password, session secret, or database password. Never put a wallet private key, seed phrase, or mnemonic in `.env`; the process exits if it sees one.

`POSTGRES_PASSWORD` is used by Postgres only when the `pgdata` volume is first created. To change it later, run `ALTER USER atlas PASSWORD '...'` inside Postgres as well.

Start:

```bash
docker compose up -d --build
docker compose ps            # all five services should become "healthy"
curl -s http://127.0.0.1:8741/health
```

Then open the dashboard (after Caddy below), sign in, enable `multi-signal` in **Strategy Lab**, and press **Start**.

## HTTPS with Cloudflare Tunnel (no open ports)

Quick test address, no account or domain needed (changes on every restart):

```bash
docker compose --profile quick-tunnel up -d
docker compose logs tunnel-quick | grep trycloudflare.com
```

Permanent address: create a tunnel in Cloudflare Zero Trust (Networks → Tunnels), add a public hostname with service `HTTP` → `127.0.0.1:8080`, put the token in `CLOUDFLARE_TUNNEL_TOKEN`, and run `docker compose --profile tunnel up -d`. Add a Cloudflare Access application with an email policy for a second sign-in in front of the dashboard. With a tunnel, the firewall can block all inbound traffic except SSH.

The quick tunnel could not be exercised from the build sandbox (its DNS blocks `api.trycloudflare.com`); the proxy, same-origin API, WebSocket, and PWA install checks were verified locally through `http://127.0.0.1:8080`.

## HTTPS with Caddy on the host (alternative)

Install Caddy on the host (<https://caddyserver.com/docs/install#debian-ubuntu-raspbian>), then:

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo sed -i 's/atlas.example.com/your.domain/' /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

`deploy/Caddyfile` forwards everything to the stack's proxy on `127.0.0.1:8080`, which serves the dashboard and the API (including the WebSocket at `/api/v1/ws`) on one origin. It adds HSTS and basic security headers. Caddy obtains the certificate itself. The API trusts `X-Forwarded-For` only from `127.0.0.1`, so rate limits and sign-in lockouts see the real client address.

Firewall: allow only SSH and HTTP/HTTPS.

```bash
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

The `NEXT_PUBLIC_*` URLs are baked into the dashboard at build time; leave them empty unless the dashboard and API are on different domains. After changing them, run `docker compose up -d --build frontend`.

## Phone app (PWA)

The dashboard has a web app manifest and icons. On Android (Chrome) use **Install app**; on iPhone (Safari) use **Share → Add to Home Screen**. It opens full screen with its own icon. There is deliberately no offline cache, so it never shows stale numbers as live. Chrome reported no installability errors in a Pixel 7 emulation.

## Updating

```bash
cd /srv/atlas-meme-ai
scripts/backup.sh                 # always back up first
git pull
docker compose up -d --build      # the API applies new migrations on start
docker compose ps
```

Migrations are additive. A restart never resets the paper book: the starting deposit is written once and history is append-only.

## Monitoring

- `GET /health` (no sign-in) reports database, Redis, and worker heartbeat. It returns 503 when the database or Redis is down; `"status": "degraded"` with a stale worker heartbeat.
- `docker compose ps` shows container health. `docker compose logs -f worker` and `docker compose logs -f backend` show structured JSON logs. API keys are redacted.
- The dashboard **Activity Logs** page lists provider failures, paper cycles, risk rejections, and sign-ins; **Settings → Data providers** shows each provider's last status.
- For an external uptime check, point a monitor such as Uptime Kuma or healthchecks.io at `https://your.domain/health` and alert on a non-200 response or `"status": "degraded"`.

## Recovery behavior

- **Worker crash:** Docker restarts it (`unless-stopped`). On start it runs every collector once; the paper cycle resumes from the database. Entries are idempotent per signal, there is at most one open position per token, and a Postgres advisory lock prevents two cycles at once.
- **API crash:** Docker restarts it; it reapplies no migration that is already recorded.
- **Server reboot:** Docker starts all services again (enable the Docker service: `sudo systemctl enable docker`).
- **Postgres restart:** pooled connections are checked before use and replaced.
- **Redis loss:** only the heartbeat, rate counters, and queued tasks are lost. Nothing in the ledger lives in Redis.
- **Provider outage:** the provider shows `unavailable`, nothing is stored, new entries are refused for stale data, and open positions keep their stop and take-profit levels until fresh data returns.

Verified on 2026-12-01 in a Docker test run: killing the worker process (a real crash, not `docker stop`) made Docker restart it, and it was healthy again within 45 seconds. `docker compose down` and `up` kept one deposit and a ledger that reconciled.

## Backup

`scripts/backup.sh` writes a compressed `pg_dump` (custom format, schema and data) of the running stack to `backups/atlas-<UTC time>.dump`, checks that the archive is readable and contains the paper ledger, and deletes dumps older than `KEEP_DAYS` (default 14).

```bash
scripts/backup.sh
BACKUP_DIR=/srv/backups KEEP_DAYS=30 scripts/backup.sh
```

Run it every night with cron (`crontab -e`):

```cron
17 3 * * * cd /srv/atlas-meme-ai && BACKUP_DIR=/srv/backups scripts/backup.sh >> /var/log/atlas-backup.log 2>&1
```

Copy backups off the server. A backup on the same disk does not survive losing the VPS. For example, with rclone to object storage:

```cron
47 3 * * * rclone copy /srv/backups remote:atlas-backups --max-age 48h
```

Dumps contain no API keys (those live only in `.env`), but they do contain your dashboard history. Keep them private. Back up `.env` separately and securely.

## Restore

```bash
scripts/restore.sh backups/atlas-20261201T030000Z.dump
```

It asks you to type `RESTORE` (or set `RESTORE_CONFIRM=yes`), then:

1. stops the dashboard, worker, and API,
2. drops and recreates the `atlas` database,
3. restores the dump with `pg_restore`,
4. runs the ledger check (`python -m app.paper.check`): one deposit, ledger cash equals the replay of every fill, position quantities and realized PnL match their trades, at most one open position per token, and equity equals capital + realized + unrealized,
5. starts the stack again.

A restore replaces the current paper book with the one in the dump. That is the only supported way to roll the book back.

You can run the ledger check at any time:

```bash
docker compose run --rm --no-deps -e RUN_MIGRATIONS=false backend python -m app.paper.check
```

Verified on 2026-12-01 in a Docker test run: a backup, a deliberate deletion of every token and portfolio snapshot, and a restore brought the data back and the ledger check passed.

### Moving to a new server

Install as above with the same `.env`, run `docker compose up -d postgres`, copy the latest dump over, run `scripts/restore.sh <dump>`, then point DNS at the new server.

## Retention

The worker's daily `atlas.retention` job deletes token and liquidity snapshots and market events after 90 days, social posts after 180 days (except posts that produced a call), system logs after 180 days, and audit events after 365 days. Signals, paper orders, positions, trades, the cash ledger, and portfolio snapshots are never deleted. The policy is in `backend/app/retention.py` and shown at `GET /api/v1/retention`.

## Split free hosting (alternative)

The dashboard can be built on Vercel with the same public `NEXT_PUBLIC_*` URLs. Postgres can be a Neon `postgres://` URL and Redis an Upstash `rediss://` URL; the API rewrites `postgres://` to the psycopg driver. The API and the Celery worker still need a machine that stays up; Vercel cannot host the worker. The backup scripts above assume the bundled Postgres; with Neon, use its point-in-time restore.
