"""Phase 4 paper ledger columns, the cash ledger table, and idempotency guards.

Revision ID: 0003_paper_ledger
Revises: 0002_domain
Create Date: 2026-12-01

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_paper_ledger"
down_revision: Union[str, Sequence[str], None] = "0002_domain"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

JSONB = postgresql.JSONB(astext_type=sa.Text())
TS = sa.DateTime(timezone=True)
NOW = sa.func.now()
MONEY = sa.Numeric(38, 18)


def upgrade() -> None:
    # Orders: one row per simulated order request, filled, partial, or rejected.
    op.add_column("paper_orders", sa.Column("signal_id", sa.BigInteger(), sa.ForeignKey("trading_signals.id")))
    op.add_column("paper_orders", sa.Column("position_id", sa.BigInteger(), sa.ForeignKey("paper_positions.id")))
    op.add_column("paper_orders", sa.Column("reason", sa.String(32), nullable=False, server_default="entry"))
    op.add_column("paper_orders", sa.Column("requested_notional_usd", MONEY))
    op.add_column("paper_orders", sa.Column("filled_quantity", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_orders", sa.Column("average_price", MONEY))
    op.add_column("paper_orders", sa.Column("quote_price", MONEY))
    op.add_column("paper_orders", sa.Column("quote_age_seconds", sa.Numeric(20, 3)))
    op.add_column("paper_orders", sa.Column("failure_reason", sa.Text()))
    op.add_column("paper_orders", sa.Column("detail", JSONB, nullable=False, server_default="{}"))
    op.add_column("paper_orders", sa.Column("updated_at", TS, nullable=False, server_default=NOW))
    op.create_index("ix_paper_orders_signal_id", "paper_orders", ["signal_id"])
    op.create_index("ix_paper_orders_position_id", "paper_orders", ["position_id"])

    # Positions: cost basis and exit state survive a worker restart.
    op.add_column("paper_positions", sa.Column("signal_id", sa.BigInteger(), sa.ForeignKey("trading_signals.id")))
    op.add_column("paper_positions", sa.Column("initial_quantity", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_positions", sa.Column("entry_price", MONEY))
    op.add_column("paper_positions", sa.Column("cost_basis_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_positions", sa.Column("realized_pnl_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_positions", sa.Column("fees_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_positions", sa.Column("slippage_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_positions", sa.Column("stop_price", MONEY))
    op.add_column("paper_positions", sa.Column("take_profit_price", MONEY))
    op.add_column("paper_positions", sa.Column("partial_take_profit_price", MONEY))
    op.add_column("paper_positions", sa.Column("trailing_stop_pct", sa.Numeric(10, 6)))
    op.add_column("paper_positions", sa.Column("high_water_price", MONEY))
    op.add_column("paper_positions", sa.Column("partial_taken", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("paper_positions", sa.Column("last_price", MONEY))
    op.add_column("paper_positions", sa.Column("last_marked_at", TS))
    op.add_column("paper_positions", sa.Column("exit_reason", sa.String(32)))
    # A token can have at most one open paper position. This is the database
    # backstop for idempotent entries after a worker restart or a duplicate job.
    op.create_index(
        "uq_paper_positions_open_token",
        "paper_positions",
        ["token_id"],
        unique=True,
        postgresql_where=sa.text("status = 'open'"),
    )

    # Fills.
    op.add_column("paper_trades", sa.Column("side", sa.String(8), nullable=False, server_default="buy"))
    op.add_column("paper_trades", sa.Column("notional_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_trades", sa.Column("slippage_usd", MONEY, nullable=False, server_default="0"))
    op.add_column("paper_trades", sa.Column("fee_breakdown", JSONB, nullable=False, server_default="{}"))
    op.add_column("paper_trades", sa.Column("realized_pnl_usd", MONEY))
    op.alter_column("paper_trades", "fee", type_=MONEY)
    op.create_index("ix_paper_trades_position_id", "paper_trades", ["position_id"])

    # Cash ledger. Cash is the sum of `amount`. Every row is an event that can
    # be replayed to rebuild the book.
    op.create_table(
        "paper_ledger_entries",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("entry_type", sa.String(32), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("idempotency_key", sa.String(160), nullable=False, unique=True),
        sa.Column("order_id", sa.BigInteger(), sa.ForeignKey("paper_orders.id")),
        sa.Column("trade_id", sa.BigInteger(), sa.ForeignKey("paper_trades.id")),
        sa.Column("detail", JSONB, nullable=False, server_default="{}"),
        sa.Column("created_at", TS, server_default=NOW, nullable=False),
    )
    op.create_index("ix_paper_ledger_entries_order_id", "paper_ledger_entries", ["order_id"])

    # Portfolio snapshots get the full accounting breakdown.
    for name in (
        "positions_value",
        "realized_pnl",
        "unrealized_pnl",
        "fees",
        "slippage",
        "exposure",
        "daily_pnl",
        "drawdown_pct",
    ):
        op.add_column("portfolio_snapshots", sa.Column(name, MONEY))
    op.add_column("portfolio_snapshots", sa.Column("open_positions", sa.Integer()))
    op.add_column("portfolio_snapshots", sa.Column("detail", JSONB, nullable=False, server_default="{}"))
    op.alter_column("portfolio_snapshots", "cash", type_=MONEY)
    op.alter_column("portfolio_snapshots", "equity", type_=MONEY)

    # Risk events: what blocked an entry or forced an exit.
    op.add_column("risk_events", sa.Column("token_id", sa.BigInteger(), sa.ForeignKey("tokens.id")))
    op.add_column("risk_events", sa.Column("kind", sa.String(64), nullable=False, server_default="entry_refused"))
    op.add_column("risk_events", sa.Column("detail", JSONB, nullable=False, server_default="{}"))
    op.create_index("ix_risk_events_created_at", "risk_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_risk_events_created_at", table_name="risk_events")
    for name in ("detail", "kind", "token_id"):
        op.drop_column("risk_events", name)

    op.alter_column("portfolio_snapshots", "equity", type_=sa.Numeric(20, 8))
    op.alter_column("portfolio_snapshots", "cash", type_=sa.Numeric(20, 8))
    for name in (
        "detail",
        "open_positions",
        "drawdown_pct",
        "daily_pnl",
        "exposure",
        "slippage",
        "fees",
        "unrealized_pnl",
        "realized_pnl",
        "positions_value",
    ):
        op.drop_column("portfolio_snapshots", name)

    op.drop_index("ix_paper_ledger_entries_order_id", table_name="paper_ledger_entries")
    op.drop_table("paper_ledger_entries")

    op.drop_index("ix_paper_trades_position_id", table_name="paper_trades")
    op.alter_column("paper_trades", "fee", type_=sa.Numeric(20, 8))
    for name in ("realized_pnl_usd", "fee_breakdown", "slippage_usd", "notional_usd", "side"):
        op.drop_column("paper_trades", name)

    op.drop_index("uq_paper_positions_open_token", table_name="paper_positions")
    for name in (
        "exit_reason",
        "last_marked_at",
        "last_price",
        "partial_taken",
        "high_water_price",
        "trailing_stop_pct",
        "partial_take_profit_price",
        "take_profit_price",
        "stop_price",
        "slippage_usd",
        "fees_usd",
        "realized_pnl_usd",
        "cost_basis_usd",
        "entry_price",
        "initial_quantity",
        "signal_id",
    ):
        op.drop_column("paper_positions", name)

    op.drop_index("ix_paper_orders_position_id", table_name="paper_orders")
    op.drop_index("ix_paper_orders_signal_id", table_name="paper_orders")
    for name in (
        "updated_at",
        "detail",
        "failure_reason",
        "quote_age_seconds",
        "quote_price",
        "average_price",
        "filled_quantity",
        "requested_notional_usd",
        "reason",
        "position_id",
        "signal_id",
    ):
        op.drop_column("paper_orders", name)
