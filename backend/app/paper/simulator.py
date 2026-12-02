"""Deterministic execution simulator for paper fills.

Model and limitations
---------------------
The simulator does not have historical pool state. It estimates an executable
price from the latest stored observation for the token:

* Quote: the stored USD price from the provider snapshot.
* Depth: the stored pool liquidity in USD. Half of it is treated as the quote
  side of a constant-product pool (x * y = k). Buying `n` USD against a quote
  reserve `R` moves the average price by `n / R`; selling a position worth `v`
  USD at the quote moves it by `v / (R + v)` the other way.
* Slippage: a configured base slippage plus an adverse drift for the simulated
  network latency, both in basis points, always against the trader.
* Partial fills: when the price impact of the full size exceeds the configured
  maximum, only the size that reaches that impact is filled.
* Failed fills: missing price, missing liquidity, stale data, or a fill below
  the minimum order size is rejected. Nothing is filled.
* Fees: the swap fee in basis points of notional, plus the network base fee
  and the priority fee in USD.

Every number is `Decimal`. No randomness: the same inputs give the same fill.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_DOWN, Decimal

from app.paper.config import PaperConfig

ZERO = Decimal(0)
ONE = Decimal(1)
BPS = Decimal(10000)
QUANT = Decimal("0.000000000001")  # quantities and USD amounts: 12 decimals
PRICE_QUANT = Decimal("0.000000000000000001")  # prices: 18 decimals, the column scale


def usd(value: Decimal) -> Decimal:
    """Round a USD amount once, where it is created, so stored rows add up exactly."""
    return value.quantize(QUANT)


def px(value: Decimal) -> Decimal:
    return value.quantize(PRICE_QUANT)


@dataclass(frozen=True)
class MarketQuote:
    price_usd: Decimal | None
    liquidity_usd: Decimal | None
    age_seconds: Decimal | None
    source: str = "unknown"


@dataclass
class Fill:
    status: str  # filled | partial | rejected
    side: str
    requested_notional_usd: Decimal = ZERO
    requested_quantity: Decimal = ZERO
    quantity: Decimal = ZERO
    price: Decimal | None = None
    notional_usd: Decimal = ZERO
    fee_usd: Decimal = ZERO
    slippage_usd: Decimal = ZERO
    price_impact_pct: Decimal = ZERO
    reason: str | None = None
    fee_breakdown: dict = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return self.status in {"filled", "partial"}


def quote_problem(quote: MarketQuote, config: PaperConfig) -> str | None:
    if quote.price_usd is None or quote.price_usd <= 0:
        return "missing price"
    if quote.liquidity_usd is None or quote.liquidity_usd <= 0:
        return "missing liquidity"
    if quote.age_seconds is None:
        return "observation time unknown"
    if quote.age_seconds > config.max_quote_age_seconds:
        return f"stale market data ({quote.age_seconds:.0f}s old, limit {config.max_quote_age_seconds}s)"
    return None


def _adverse_bps(config: PaperConfig) -> Decimal:
    latency_seconds = Decimal(config.latency_ms) / Decimal(1000)
    return config.base_slippage_bps + config.latency_drift_bps_per_second * latency_seconds


def _fees(notional: Decimal, config: PaperConfig) -> tuple[Decimal, dict]:
    swap = usd(notional * config.swap_fee_bps / BPS)
    network = usd(config.network_fee_usd)
    priority = usd(config.priority_fee_usd)
    total = swap + network + priority
    breakdown = {
        "swap_fee_usd": str(swap),
        "network_fee_usd": str(network),
        "priority_fee_usd": str(priority),
    }
    return total, breakdown


def simulate_buy(notional_usd: Decimal, quote: MarketQuote, config: PaperConfig) -> Fill:
    """Spend up to `notional_usd` (before fees) on the token."""
    fill = Fill(status="rejected", side="buy", requested_notional_usd=notional_usd)
    problem = quote_problem(quote, config)
    if problem:
        fill.reason = problem
        return fill
    if notional_usd <= 0:
        fill.reason = "non-positive size"
        return fill
    price = quote.price_usd
    reserve = quote.liquidity_usd / 2
    # Largest notional whose impact stays at or under the cap: n / R <= cap.
    cap_notional = reserve * config.max_price_impact_pct
    notional = usd(min(notional_usd, cap_notional))
    if notional < config.min_order_usd:
        fill.reason = (
            "pool too shallow for the minimum order"
            if notional < notional_usd
            else "order below minimum size"
        )
        return fill
    impact = notional / reserve
    adverse = _adverse_bps(config) / BPS
    exec_price = px(price * (ONE + impact) * (ONE + adverse))
    quantity = (notional / exec_price).quantize(QUANT, rounding=ROUND_DOWN)
    if quantity <= 0:
        fill.reason = "fill quantity rounds to zero"
        return fill
    fee, breakdown = _fees(notional, config)
    fill.status = "filled" if notional == usd(notional_usd) else "partial"
    fill.quantity = quantity
    fill.price = exec_price
    fill.notional_usd = notional
    fill.fee_usd = fee
    fill.fee_breakdown = breakdown
    fill.price_impact_pct = impact
    # Slippage cost: what the trader paid above the quote for this quantity.
    fill.slippage_usd = usd(notional - quantity * price)
    if fill.status == "partial":
        fill.reason = "partial fill: price impact cap reached"
    return fill


def simulate_sell(quantity: Decimal, quote: MarketQuote, config: PaperConfig) -> Fill:
    """Sell up to `quantity` tokens. Proceeds are before fees in `notional_usd`."""
    fill = Fill(status="rejected", side="sell", requested_quantity=quantity)
    problem = quote_problem(quote, config)
    if problem:
        fill.reason = problem
        return fill
    if quantity <= 0:
        fill.reason = "non-positive size"
        return fill
    price = quote.price_usd
    reserve = quote.liquidity_usd / 2
    # Sell-side impact for value v: v / (R + v). Cap it, solve for v.
    cap = config.max_price_impact_pct
    cap_value = reserve * cap / (ONE - cap)
    value = quantity * price
    sell_quantity = quantity
    if value > cap_value:
        sell_quantity = (cap_value / price).quantize(QUANT, rounding=ROUND_DOWN)
        value = sell_quantity * price
    if sell_quantity <= 0:
        fill.reason = "fill quantity rounds to zero"
        return fill
    impact = value / (reserve + value)
    adverse = _adverse_bps(config) / BPS
    exec_price = px(price * (ONE - impact) * (ONE - adverse))
    if exec_price <= 0:
        fill.reason = "no executable sell price"
        return fill
    proceeds = usd(sell_quantity * exec_price)
    fee, breakdown = _fees(proceeds, config)
    if proceeds <= fee:
        fill.reason = "proceeds would not cover fees"
        return fill
    fill.status = "filled" if sell_quantity == quantity else "partial"
    fill.quantity = sell_quantity
    fill.price = exec_price
    fill.notional_usd = proceeds
    fill.fee_usd = fee
    fill.fee_breakdown = breakdown
    fill.price_impact_pct = impact
    fill.slippage_usd = usd(value - proceeds)
    if sell_quantity < quantity:
        fill.reason = "partial fill: sell-side liquidity cap reached"
    return fill
