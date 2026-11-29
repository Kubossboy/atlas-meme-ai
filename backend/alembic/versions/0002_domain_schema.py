"""Domain tables from the master spec section 13.

Revision ID: 0002_domain
Revises: 0001_initial
Create Date: 2026-11-29

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_domain"
down_revision: Union[str, Sequence[str], None] = "0001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

JSONB = postgresql.JSONB(astext_type=sa.Text())
TS = sa.DateTime(timezone=True)
NOW = sa.func.now()


def _id() -> sa.Column:
    return sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True)


def _created() -> sa.Column:
    return sa.Column("created_at", TS, server_default=NOW, nullable=False)


def upgrade() -> None:
    op.create_table(
        "wallets",
        _id(),
        sa.Column("address", sa.String(64), nullable=False, unique=True),
        sa.Column("chain", sa.String(32), nullable=False, server_default="solana"),
        sa.Column("classification", sa.String(64)),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "wallet_clusters",
        _id(),
        sa.Column("cluster_key", sa.String(64), nullable=False),
        sa.Column("wallet_id", sa.BigInteger(), sa.ForeignKey("wallets.id"), nullable=False),
        sa.Column("label", sa.String(128)),
        _created(),
        sa.UniqueConstraint("cluster_key", "wallet_id", name="uq_wallet_cluster_member"),
    )
    op.create_index("ix_wallet_clusters_wallet_id", "wallet_clusters", ["wallet_id"])
    op.create_table(
        "wallet_transactions",
        _id(),
        sa.Column("wallet_id", sa.BigInteger(), sa.ForeignKey("wallets.id"), nullable=False),
        sa.Column("signature", sa.String(128), nullable=False, unique=True),
        sa.Column("slot", sa.BigInteger()),
        sa.Column("observed_at", TS),
        sa.Column("retrieved_at", TS, server_default=NOW, nullable=False),
        sa.Column("attribution_status", sa.String(32), nullable=False, server_default="uncertain"),
        sa.Column("raw", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_wallet_transactions_wallet_id", "wallet_transactions", ["wallet_id"])
    op.create_table(
        "wallet_performance",
        _id(),
        sa.Column("wallet_id", sa.BigInteger(), sa.ForeignKey("wallets.id"), nullable=False, unique=True),
        sa.Column("metrics", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("calculated_at", TS),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "tracked_social_accounts",
        _id(),
        sa.Column("platform", sa.String(32), nullable=False, server_default="x"),
        sa.Column("handle", sa.String(64), nullable=False),
        sa.Column("external_id", sa.String(64)),
        sa.Column("category", sa.String(64)),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
        sa.UniqueConstraint("platform", "handle", name="uq_social_account_handle"),
    )
    op.create_table(
        "tokens",
        _id(),
        sa.Column("mint", sa.String(64), nullable=False, unique=True),
        sa.Column("symbol", sa.String(32)),
        sa.Column("name", sa.String(128)),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "social_posts",
        _id(),
        sa.Column("account_id", sa.BigInteger(), sa.ForeignKey("tracked_social_accounts.id"), nullable=False),
        sa.Column("external_id", sa.String(64), nullable=False),
        sa.Column("published_at", TS),
        sa.Column("text", sa.Text()),
        sa.Column("raw", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("retrieved_at", TS, server_default=NOW, nullable=False),
        _created(),
        sa.UniqueConstraint("account_id", "external_id", name="uq_social_post_external"),
    )
    op.create_index("ix_social_posts_account_id", "social_posts", ["account_id"])
    op.create_table(
        "social_calls",
        _id(),
        sa.Column("post_id", sa.BigInteger(), sa.ForeignKey("social_posts.id"), nullable=False),
        sa.Column("account_id", sa.BigInteger(), sa.ForeignKey("tracked_social_accounts.id"), nullable=False),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id")),
        sa.Column("ticker", sa.String(32)),
        sa.Column("mint", sa.String(64)),
        sa.Column("evidence", sa.Text()),
        sa.Column("called_at", TS),
        _created(),
    )
    op.create_index("ix_social_calls_post_id", "social_calls", ["post_id"])
    op.create_index("ix_social_calls_token_id", "social_calls", ["token_id"])
    op.create_table(
        "social_performance",
        _id(),
        sa.Column("account_id", sa.BigInteger(), sa.ForeignKey("tracked_social_accounts.id"), nullable=False, unique=True),
        sa.Column("metrics", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("calculated_at", TS),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "token_snapshots",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id"), nullable=False),
        sa.Column("source_provider", sa.String(64), nullable=False),
        sa.Column("source_identifier", sa.String(128)),
        sa.Column("observed_at", TS),
        sa.Column("retrieved_at", TS, server_default=NOW, nullable=False),
        sa.Column("quality_status", sa.String(32), nullable=False, server_default="unavailable"),
        sa.Column("payload", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_token_snapshots_token_observed", "token_snapshots", ["token_id", "observed_at"])
    op.create_table(
        "liquidity_snapshots",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id"), nullable=False),
        sa.Column("source_provider", sa.String(64), nullable=False),
        sa.Column("source_identifier", sa.String(128)),
        sa.Column("observed_at", TS),
        sa.Column("retrieved_at", TS, server_default=NOW, nullable=False),
        sa.Column("quality_status", sa.String(32), nullable=False, server_default="unavailable"),
        sa.Column("payload", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_liquidity_snapshots_token_id", "liquidity_snapshots", ["token_id"])
    op.create_table(
        "market_events",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id")),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("source_provider", sa.String(64), nullable=False),
        sa.Column("observed_at", TS),
        sa.Column("retrieved_at", TS, server_default=NOW, nullable=False),
        sa.Column("payload", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_market_events_token_id", "market_events", ["token_id"])
    op.create_table(
        "trading_strategies",
        _id(),
        sa.Column("name", sa.String(128), nullable=False, unique=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "strategy_versions",
        _id(),
        sa.Column("strategy_id", sa.BigInteger(), sa.ForeignKey("trading_strategies.id"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("config", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("approved", sa.Boolean(), nullable=False, server_default=sa.false()),
        _created(),
        sa.UniqueConstraint("strategy_id", "version", name="uq_strategy_version"),
    )
    op.create_table(
        "trading_signals",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id"), nullable=False),
        sa.Column("strategy_version_id", sa.BigInteger(), sa.ForeignKey("strategy_versions.id")),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("scores", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_trading_signals_token_id", "trading_signals", ["token_id"])
    op.create_table(
        "signal_evidence",
        _id(),
        sa.Column("signal_id", sa.BigInteger(), sa.ForeignKey("trading_signals.id"), nullable=False),
        sa.Column("source", sa.String(64), nullable=False),
        sa.Column("detail", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_signal_evidence_signal_id", "signal_evidence", ["signal_id"])
    op.create_table(
        "paper_orders",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id"), nullable=False),
        sa.Column("strategy_version_id", sa.BigInteger(), sa.ForeignKey("strategy_versions.id")),
        sa.Column("side", sa.String(8), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("idempotency_key", sa.String(128), nullable=False, unique=True),
        sa.Column("quantity", sa.Numeric(38, 18), nullable=False),
        _created(),
    )
    op.create_index("ix_paper_orders_token_id", "paper_orders", ["token_id"])
    op.create_table(
        "paper_positions",
        _id(),
        sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id"), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("quantity", sa.Numeric(38, 18), nullable=False),
        sa.Column("opened_at", TS),
        sa.Column("closed_at", TS),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_index("ix_paper_positions_token_id", "paper_positions", ["token_id"])
    op.create_table(
        "paper_trades",
        _id(),
        sa.Column("order_id", sa.BigInteger(), sa.ForeignKey("paper_orders.id"), nullable=False),
        sa.Column("position_id", sa.BigInteger(), sa.ForeignKey("paper_positions.id"), nullable=False),
        sa.Column("price", sa.Numeric(38, 18), nullable=False),
        sa.Column("quantity", sa.Numeric(38, 18), nullable=False),
        sa.Column("fee", sa.Numeric(20, 8), nullable=False, server_default="0"),
        sa.Column("executed_at", TS),
        _created(),
    )
    op.create_index("ix_paper_trades_order_id", "paper_trades", ["order_id"])
    op.create_table(
        "portfolio_snapshots",
        _id(),
        sa.Column("cash", sa.Numeric(20, 8)),
        sa.Column("equity", sa.Numeric(20, 8)),
        sa.Column("captured_at", TS),
        _created(),
    )
    op.create_index("ix_portfolio_snapshots_captured_at", "portfolio_snapshots", ["captured_at"])
    op.create_table(
        "risk_events",
        _id(),
        sa.Column("signal_id", sa.BigInteger(), sa.ForeignKey("trading_signals.id")),
        sa.Column("reason", sa.Text(), nullable=False),
        _created(),
    )
    op.create_table(
        "provider_status",
        _id(),
        sa.Column("provider_id", sa.String(64), nullable=False, unique=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("detail", sa.Text(), nullable=False),
        sa.Column("checked_at", TS, server_default=NOW, nullable=False),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )
    op.create_table(
        "system_logs",
        _id(),
        sa.Column("level", sa.String(16), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("detail", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
    )
    op.create_index("ix_system_logs_created_at", "system_logs", ["created_at"])
    op.create_table(
        "user_settings",
        _id(),
        sa.Column("key", sa.String(128), nullable=False, unique=True),
        sa.Column("value", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        _created(),
        sa.Column("updated_at", TS, server_default=NOW, nullable=False),
    )


def downgrade() -> None:
    for name in (
        "user_settings",
        "system_logs",
        "provider_status",
        "risk_events",
        "portfolio_snapshots",
        "paper_trades",
        "paper_positions",
        "paper_orders",
        "signal_evidence",
        "trading_signals",
        "strategy_versions",
        "trading_strategies",
        "market_events",
        "liquidity_snapshots",
        "token_snapshots",
        "social_performance",
        "social_calls",
        "social_posts",
        "tokens",
        "tracked_social_accounts",
        "wallet_performance",
        "wallet_transactions",
        "wallet_clusters",
        "wallets",
    ):
        op.drop_table(name)
