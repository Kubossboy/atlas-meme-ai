import os
import subprocess
import sys
from pathlib import Path

os.environ.setdefault("ATLAS_ENV", "development")
os.environ.setdefault("EXECUTION_MODE", "paper")
os.environ.setdefault(
    "DATABASE_URL",
    "postgresql+psycopg://atlas:atlas@localhost:5432/atlas_test",
)
os.environ.setdefault("REDIS_URL", "redis://localhost:6379/1")
os.environ.setdefault("DASHBOARD_USERNAME", "atlas")
os.environ.setdefault("DASHBOARD_PASSWORD", "atlas-local-dev")
os.environ.setdefault("SESSION_SECRET", "dev-session-secret-change")
os.environ.setdefault(
    "CORS_ORIGINS",
    "http://localhost:43123,http://127.0.0.1:43123,http://test",
)
os.environ.setdefault("COOKIE_SECURE", "false")
os.environ.setdefault("COOKIE_SAMESITE", "lax")
# Tests must not read developer credentials from the gitignored .env.
os.environ["HELIUS_API_KEY"] = ""
os.environ["BIRDEYE_API_KEY"] = ""
os.environ["X_BEARER_TOKEN"] = ""
os.environ["JUPITER_API_KEY"] = ""

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.config import get_settings
from app.main import app
from app.workers.tasks import write_heartbeat

BACKEND = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session", autouse=True)
def apply_migrations():
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=BACKEND,
        check=True,
    )


@pytest.fixture
async def client():
    get_settings.cache_clear()
    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as http:
            ready = await http.get("/health")
            assert ready.status_code in {200, 503}
            write_heartbeat()
            async with app.state.session_factory() as session:
                await session.execute(
                    text(
                        "TRUNCATE TABLE paper_ledger_entries, signal_evidence, trading_signals, paper_trades, "
                        "paper_orders, paper_positions, strategy_versions, trading_strategies, "
                        "social_calls, social_posts, social_performance, tracked_social_accounts, "
                        "liquidity_snapshots, token_snapshots, market_events, tokens, "
                        "wallet_transactions, wallet_performance, wallet_clusters, wallets, "
                        "provider_status, portfolio_snapshots, risk_events, user_settings, "
                        "system_logs, audit_events RESTART IDENTITY CASCADE"
                    )
                )
                await session.commit()
            await app.state.redis.flushdb()
            write_heartbeat()
            yield http
    get_settings.cache_clear()
