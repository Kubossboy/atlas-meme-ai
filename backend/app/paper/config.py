"""Paper trading settings. Defaults are spec section 10. Stored in `user_settings`."""

from __future__ import annotations

from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SETTINGS_KEY = "paper_trading"

D = Decimal


class PaperConfig(BaseModel):
    """Every value the dashboard may adjust. Percentages are fractions (0.01 = 1%)."""

    model_config = ConfigDict(extra="forbid")

    # Portfolio and risk limits (spec section 10 defaults).
    starting_capital_usd: Decimal = Field(default=D("500"), gt=0, le=D("10000000"))
    risk_per_trade_pct: Decimal = Field(default=D("0.01"), gt=0, le=D("0.2"))
    max_risk_per_trade_pct: Decimal = Field(default=D("0.02"), gt=0, le=D("0.2"))
    max_portfolio_exposure_pct: Decimal = Field(default=D("0.50"), gt=0, le=1)
    max_open_positions: int = Field(default=5, ge=1, le=50)
    max_position_pct: Decimal = Field(default=D("0.10"), gt=0, le=1)
    daily_loss_limit_pct: Decimal = Field(default=D("0.05"), gt=0, le=1)
    min_order_usd: Decimal = Field(default=D("5"), gt=0)

    # Exits. Prices are relative to the average entry price.
    stop_loss_pct: Decimal = Field(default=D("0.15"), gt=0, lt=1)
    partial_take_profit_pct: Decimal = Field(default=D("0.30"), gt=0)
    partial_take_profit_fraction: Decimal = Field(default=D("0.50"), gt=0, lt=1)
    take_profit_pct: Decimal = Field(default=D("1.00"), gt=0)
    trailing_stop_pct: Decimal = Field(default=D("0.20"), gt=0, lt=1)
    max_holding_hours: int = Field(default=72, ge=1, le=24 * 30)

    # Entry selection.
    signal_max_age_seconds: int = Field(default=900, ge=60, le=86400)
    min_liquidity_usd: Decimal = Field(default=D("10000"), ge=0)

    # Execution simulator.
    max_quote_age_seconds: int = Field(default=180, ge=10, le=3600)
    base_slippage_bps: Decimal = Field(default=D("50"), ge=0, le=D("2000"))
    latency_ms: int = Field(default=1500, ge=0, le=120000)
    latency_drift_bps_per_second: Decimal = Field(default=D("10"), ge=0, le=D("1000"))
    max_price_impact_pct: Decimal = Field(default=D("0.03"), gt=0, lt=1)
    swap_fee_bps: Decimal = Field(default=D("25"), ge=0, le=D("1000"))
    network_fee_usd: Decimal = Field(default=D("0.002"), ge=0)
    priority_fee_usd: Decimal = Field(default=D("0.02"), ge=0)

    @model_validator(mode="after")
    def consistent(self) -> "PaperConfig":
        if self.risk_per_trade_pct > self.max_risk_per_trade_pct:
            raise ValueError("risk_per_trade_pct cannot exceed max_risk_per_trade_pct")
        if self.max_position_pct > self.max_portfolio_exposure_pct:
            raise ValueError("max_position_pct cannot exceed max_portfolio_exposure_pct")
        if self.partial_take_profit_pct >= self.take_profit_pct:
            raise ValueError("partial_take_profit_pct must be below take_profit_pct")
        return self

    def public(self) -> dict:
        return {key: str(value) if isinstance(value, Decimal) else value for key, value in self.model_dump().items()}


def load_config(stored: dict | None) -> PaperConfig:
    """Build the config from a stored dict. Unknown or invalid stored values fall back to defaults."""
    if not stored:
        return PaperConfig()
    known = {key: value for key, value in stored.items() if key in PaperConfig.model_fields}
    try:
        return PaperConfig(**known)
    except Exception:
        return PaperConfig()
