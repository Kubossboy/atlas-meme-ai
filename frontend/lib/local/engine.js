// ATLAS browser engine: scoring, execution simulator, risk limits, exits, and
// the paper ledger, ported from the backend (backend/app/intelligence and
// backend/app/paper). Pure functions over plain objects so they run in the
// browser and in `node --test`. Paper only: nothing here can sign or send a
// transaction, and it never asks for a wallet key.

import { featuresFor } from "./dataset.js";
import { predict } from "./model.js";

export const DEFAULTS = Object.freeze({
  startingCapital: 500,
  riskPerTradePct: 0.01,
  maxRiskPerTradePct: 0.02,
  maxPortfolioExposurePct: 0.5,
  maxOpenPositions: 3,
  // Entry pacing: at most this many buys per pass, and a pause between buys,
  // so the bot does not fill every slot at once on the same market move.
  maxEntriesPerCycle: 1,
  minMinutesBetweenEntries: 10,
  maxPositionPct: 0.1,
  dailyLossLimitPct: 0.05,
  minOrderUsd: 5,
  minLiquidityUsd: 10000,
  stopLossPct: 0.15,
  partialTakeProfitPct: 0.3,
  partialTakeProfitFraction: 0.5,
  takeProfitPct: 1.0,
  trailingStopPct: 0.2,
  maxHoldingHours: 72,
  maxQuoteAgeSeconds: 180,
  baseSlippageBps: 50,
  latencyMs: 1500,
  latencyDriftBpsPerSecond: 10,
  maxPriceImpactPct: 0.03,
  swapFeeBps: 25,
  networkFeeUsd: 0.002,
  priorityFeeUsd: 0.02,
  entryCooldownMinutes: 15,
  stopLossCooldownHours: 24,
});

// Lite factors. The full app also has smart-wallet and X factors; Lite
// replaces them with on-chain trading activity (volume relative to pool
// depth), which DexScreener reports for every token.
export const WEIGHTS = Object.freeze({
  onchain_momentum: 0.2,
  token_safety: 0.2,
  market: 0.15,
  trading_activity: 0.15,
  smart_money: 0.25,
});

/**
 * Smart-money factor from watched wallets (browser mode, Helius). `smart` is
 * { buyers, sellers } distinct wallets in the recent window, or undefined when
 * no watched wallet touched the token: then the factor has no data (null).
 */
export function smartMoneyScore(smart) {
  if (!smart || (!smart.buyers && !smart.sellers)) return null;
  if (smart.buyers > 0) return clamp(60 + 15 * (smart.buyers - 1) - 15 * smart.sellers, 0, 100);
  return clamp(40 - 10 * (smart.sellers - 1), 0, 100);
}

const BPS = 10000;
export const usd = (x) => Math.round(x * 1e8) / 1e8;
const qtyFloor = (x) => Math.floor(x * 1e9) / 1e9;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

export function validateConfig(config) {
  const c = { ...DEFAULTS, ...config };
  const problems = [];
  for (const [key, value] of Object.entries(c)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) problems.push(`${key} must be a non-negative number`);
  }
  if (c.riskPerTradePct > c.maxRiskPerTradePct) problems.push("riskPerTradePct cannot exceed maxRiskPerTradePct");
  if (c.maxPositionPct > c.maxPortfolioExposurePct) problems.push("maxPositionPct cannot exceed maxPortfolioExposurePct");
  if (c.partialTakeProfitPct >= c.takeProfitPct) problems.push("partialTakeProfitPct must be below takeProfitPct");
  if (c.stopLossPct <= 0 || c.stopLossPct >= 1) problems.push("stopLossPct must be between 0 and 1");
  if (c.maxOpenPositions < 1) problems.push("maxOpenPositions must be at least 1");
  if (!(c.maxEntriesPerCycle >= 1)) problems.push("maxEntriesPerCycle must be at least 1");
  if (!(c.minMinutesBetweenEntries >= 0)) problems.push("minMinutesBetweenEntries cannot be negative");
  return problems;
}

// ---------------------------------------------------------------- intelligence

export function assessToken(facts) {
  const confirmed = [];
  const indicators = [];
  const unknown = [];
  let score = 70;
  const { mintAuthorityActive: mint, freezeAuthorityActive: freeze, liquidityUsd: liq, priceChange24h: change } = facts;
  if (mint === true) {
    confirmed.push("mint authority active");
    score -= 25;
  } else if (mint === false) confirmed.push("mint authority revoked");
  else {
    unknown.push("mint authority");
    score -= 8;
  }
  if (freeze === true) {
    confirmed.push("freeze authority active");
    score -= 30;
  } else if (freeze === false) confirmed.push("freeze authority revoked");
  else {
    unknown.push("freeze authority");
    score -= 8;
  }
  if (liq == null) {
    unknown.push("liquidity");
    score -= 10;
  } else if (liq < 5000) {
    indicators.push("low liquidity");
    score -= 20;
  } else if (liq < 25000) {
    indicators.push("modest liquidity");
    score -= 8;
  }
  const top = facts.holderTopPct;
  if (top == null) unknown.push("holder concentration");
  else if (top >= 0.8) {
    indicators.push("top holders control 80%+");
    score -= 15;
  } else confirmed.push(`top holders hold ${Math.round(top * 100)}%`);
  const extreme = typeof change === "number" && change >= 100;
  if (extreme) {
    indicators.push("price already up 100%+ in 24h");
    score -= 10;
  }
  score = Math.round(clamp(score, 0, unknown.length ? 85 : 100) * 100) / 100;
  return { safety: score, confirmed, indicators, unknown, extreme };
}

export function marketRegime(solPrices, tradeableTokenCount) {
  if (solPrices.length < 2) {
    return { regime: "insufficient data", recommendation: "NO TRADE", reasons: ["fewer than two SOL prices"] };
  }
  const first = solPrices[0];
  const last = solPrices[solPrices.length - 1];
  const ret = first ? last / first - 1 : 0;
  const rets = [];
  for (let i = 1; i < solPrices.length; i += 1) if (solPrices[i - 1]) rets.push(solPrices[i] / solPrices[i - 1] - 1);
  let vol = null;
  if (rets.length >= 2) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
  }
  if (tradeableTokenCount < 3) {
    return { regime: "low-liquidity", recommendation: "NO TRADE", reasons: [`only ${tradeableTokenCount} tokens have $10,000+ liquidity; 3 required`], solReturn: ret };
  }
  if (ret <= -0.08) return { regime: "weak market", recommendation: "NO TRADE", reasons: ["SOL fell 8%+"], solReturn: ret };
  if (vol !== null && vol >= 0.05) return { regime: "high-volatility", recommendation: "TRADEABLE", reasons: ["SOL is volatile"], solReturn: ret };
  if (ret >= 0.03) return { regime: "strong market", recommendation: "TRADEABLE", reasons: ["SOL rose 3%+"], solReturn: ret };
  return { regime: "neutral", recommendation: "TRADEABLE", reasons: ["SOL path is not extreme"], solReturn: ret };
}

export function activityScore(volume24h, liquidityUsd) {
  if (volume24h == null || !liquidityUsd) return null;
  const turnover = volume24h / liquidityUsd;
  return Math.round(clamp(30 + 20 * Math.log2(1 + turnover), 0, 95) * 100) / 100;
}

export const DEFAULT_BUY_SCORE = 70;

/**
 * Entry timing filters (fixed, never tuned): a BUY waits while the token is
 * spiking (chasing the top), falling right now, or sold harder than bought in
 * the last 5 minutes. Missing short-term data skips the check.
 */
export const ENTRY_FILTERS = Object.freeze({ maxChange5m: 12, maxChange1h: 50, minChange5m: -5, minBuyRatio5m: 0.5, minTxns5m: 20 });

export function entryTimingProblem(token) {
  const f = ENTRY_FILTERS;
  const c5 = token.priceChange5m;
  const c1h = token.priceChange1h;
  if (typeof c5 === "number" && c5 > f.maxChange5m) return `chasing: up ${Math.round(c5)}% in 5 minutes`;
  if (typeof c1h === "number" && c1h > f.maxChange1h) return `chasing: up ${Math.round(c1h)}% in 1 hour`;
  if (typeof c5 === "number" && c5 < f.minChange5m) return `falling: ${Math.round(c5)}% in 5 minutes`;
  const buys = token.buys5m;
  const sells = token.sells5m;
  if (typeof buys === "number" && typeof sells === "number" && buys + sells >= f.minTxns5m && buys / (buys + sells) < f.minBuyRatio5m) {
    return `more sells than buys in 5 minutes (${buys}/${sells})`;
  }
  return null;
}

/**
 * `strategy` = { weights, buyScore } overrides the default weights and BUY
 * score (the self-learning loop tunes them). The other BUY conditions
 * (confidence >= 0.6, 3+ factors, safety >= 55, tradeable regime, anti-FOMO)
 * never change.
 */
export function scoreToken(token, regime, authorities = {}, smart = undefined, strategy = undefined) {
  const weights = strategy?.weights ?? WEIGHTS;
  const buyScore = strategy?.buyScore ?? DEFAULT_BUY_SCORE;
  const risk = assessToken({
    mintAuthorityActive: authorities.mintAuthorityActive,
    freezeAuthorityActive: authorities.freezeAuthorityActive,
    liquidityUsd: token.liquidityUsd,
    priceChange24h: token.priceChange24h,
    holderTopPct: authorities.holderTopPct,
  });
  let market = regime.recommendation === "NO TRADE" ? 30 : regime.regime === "strong market" ? 70 : 50;
  if (regime.regime === "insufficient data") market = null;
  const factors = {
    onchain_momentum: token.priceChange24h == null ? null : clamp(50 + token.priceChange24h, 0, 100),
    token_safety: risk.safety,
    market,
    trading_activity: activityScore(token.volume24h, token.liquidityUsd),
    smart_money: smartMoneyScore(smart),
  };
  let weighted = 0;
  let weightSum = 0;
  let used = 0;
  const breakdown = [];
  for (const [name, weight] of Object.entries(weights)) {
    const value = factors[name];
    breakdown.push({ factor: name, weight, score: value, used: value != null });
    if (value == null) continue;
    weighted += value * weight;
    weightSum += weight;
    used += 1;
  }
  const score = weightSum ? Math.round((weighted / weightSum) * 100) / 100 : null;
  const confidence = Math.round(weightSum * 10000) / 10000;
  const reasons = [];
  let action = "WAIT";
  if (score === null) reasons.push("no factor had data");
  else if (regime.recommendation === "NO TRADE") reasons.push("market regime says no trade");
  else if (risk.extreme) reasons.push("anti-FOMO: already up 100%+");
  else if (risk.safety < 40) {
    action = "AVOID";
    reasons.push("safety below 40");
  } else if (used < 3 || confidence < 0.6) reasons.push("fewer than 3 factors or confidence below 0.6");
  else if (score >= buyScore && risk.safety >= 55 && entryTimingProblem(token)) reasons.push(entryTimingProblem(token));
  else if (score >= buyScore && risk.safety >= 55) {
    action = "BUY";
    reasons.push("score, safety, and factors cleared the buy rule");
    if (smart?.buyers) reasons.push(`${smart.buyers} watched wallet(s) bought recently`);
  } else if (score < 35) {
    action = "AVOID";
    reasons.push("score below 35");
  } else reasons.push("score not strong enough");
  return { mint: token.mint, symbol: token.symbol, action, score, confidence, safety: risk.safety, risk, factors: breakdown, reasons };
}

// ------------------------------------------------------------------- simulator

export function quoteProblem(quote, config) {
  if (!(quote.priceUsd > 0)) return "missing price";
  if (!(quote.liquidityUsd > 0)) return "missing liquidity";
  if (quote.ageSeconds == null) return "unknown data time";
  if (quote.ageSeconds > config.maxQuoteAgeSeconds) return `stale data (${Math.round(quote.ageSeconds)}s)`;
  return null;
}

const adverse = (c) => (c.baseSlippageBps + c.latencyDriftBpsPerSecond * (c.latencyMs / 1000)) / BPS;

function fees(notional, c) {
  const swap = usd((notional * c.swapFeeBps) / BPS);
  return { total: usd(swap + c.networkFeeUsd + c.priorityFeeUsd), swap };
}

export function simulateBuy(notionalUsd, quote, c) {
  const problem = quoteProblem(quote, c);
  if (problem) return { status: "rejected", reason: problem };
  const reserve = quote.liquidityUsd / 2;
  const notional = usd(Math.min(notionalUsd, reserve * c.maxPriceImpactPct));
  if (notional < c.minOrderUsd) {
    return { status: "rejected", reason: notional < notionalUsd ? "pool too shallow for the minimum order" : "order below minimum size" };
  }
  const impact = notional / reserve;
  const price = quote.priceUsd * (1 + impact) * (1 + adverse(c));
  const quantity = qtyFloor(notional / price);
  if (quantity <= 0) return { status: "rejected", reason: "quantity rounds to zero" };
  const fee = fees(notional, c);
  return {
    status: notional < usd(notionalUsd) ? "partial" : "filled",
    side: "buy",
    quantity,
    price,
    notional,
    fee: fee.total,
    slippage: usd(notional - quantity * quote.priceUsd),
    impact,
  };
}

export function simulateSell(quantity, quote, c) {
  const problem = quoteProblem(quote, c);
  if (problem) return { status: "rejected", reason: problem };
  const reserve = quote.liquidityUsd / 2;
  const capValue = (reserve * c.maxPriceImpactPct) / (1 - c.maxPriceImpactPct);
  let sellQty = quantity;
  let value = quantity * quote.priceUsd;
  if (value > capValue) {
    sellQty = qtyFloor(capValue / quote.priceUsd);
    value = sellQty * quote.priceUsd;
  }
  if (sellQty <= 0) return { status: "rejected", reason: "quantity rounds to zero" };
  const impact = value / (reserve + value);
  const price = quote.priceUsd * (1 - impact) * (1 - adverse(c));
  const proceeds = usd(sellQty * price);
  const fee = fees(proceeds, c);
  if (proceeds <= fee.total) return { status: "rejected", reason: "proceeds would not cover fees" };
  return {
    status: sellQty < quantity ? "partial" : "filled",
    side: "sell",
    quantity: sellQty,
    price,
    notional: proceeds,
    fee: fee.total,
    slippage: usd(value - proceeds),
    impact,
  };
}

// ------------------------------------------------------------- state & ledger

export function newState(config = {}) {
  const c = { ...DEFAULTS, ...config };
  return {
    version: 2,
    createdAt: null,
    status: "stopped",
    strategyEnabled: true,
    config: c,
    cash: c.startingCapital,
    startingCapital: c.startingCapital,
    positions: [],
    trades: [],
    orders: [],
    riskEvents: [],
    log: [],
    handled: {},
    solPrices: [],
    authorities: {},
    equityHistory: [],
    dayStart: null,
    lastSignals: [],
    lastTokens: [],
    lastRegime: null,
    providers: {},
    nextId: 1,
  };
}

const mark = (p) => (p.lastPrice ?? p.entryPrice ?? 0);

export function portfolio(state) {
  const open = state.positions.filter((p) => p.status === "open");
  const positionsValue = open.reduce((a, p) => a + p.quantity * mark(p), 0);
  const unrealized = open.reduce((a, p) => a + (p.quantity * mark(p) - p.costBasis), 0);
  const realized = state.positions.reduce((a, p) => a + p.realized, 0);
  const fees = state.trades.reduce((a, t) => a + t.fee, 0);
  const equity = state.cash + positionsValue;
  const peak = Math.max(state.startingCapital, equity, ...state.equityHistory.map((h) => h.equity));
  const dayStartEquity = state.dayStart?.equity ?? state.startingCapital;
  return {
    cash: state.cash,
    positionsValue,
    equity,
    realized,
    unrealized,
    fees,
    exposurePct: equity > 0 ? positionsValue / equity : 0,
    openPositions: open.length,
    dailyPnl: equity - dayStartEquity,
    dayStartEquity,
    drawdownPct: peak > 0 ? (peak - equity) / peak : 0,
  };
}

/** Rebuild cash from the trade list. Used to check the book is consistent. */
export function replayCash(state) {
  return state.trades.reduce((cash, t) => (t.side === "buy" ? cash - t.notional - t.fee : cash + t.notional - t.fee), state.startingCapital);
}

function logEvent(state, now, kind, text) {
  state.log.unshift({ id: state.nextId++, at: now, kind, text });
  if (state.log.length > 300) state.log.length = 300;
}

function riskEvent(state, now, kind, reason, mint) {
  const recent = state.riskEvents.find((e) => e.kind === kind && e.mint === mint && e.reason === reason && now - e.at < 3600e3);
  if (recent) return;
  state.riskEvents.unshift({ id: state.nextId++, at: now, kind, reason, mint: mint ?? null });
  if (state.riskEvents.length > 300) state.riskEvents.length = 300;
}

function recordOrder(state, now, order) {
  const row = { id: state.nextId++, createdAt: now, ...order };
  state.orders.unshift(row);
  if (state.orders.length > 500) state.orders.length = 500;
  return row;
}

export function sizeEntry(state, mint, now = Date.now()) {
  const c = state.config;
  const book = portfolio(state);
  const reasons = [];
  if (state.positions.some((p) => p.status === "open" && p.mint === mint)) reasons.push("a position in this token is already open");
  if (book.openPositions >= c.maxOpenPositions) reasons.push(`max ${c.maxOpenPositions} open positions`);
  const stoppedAt = state.positions.find((p) => p.mint === mint && p.exitReason === "stop_loss")?.closedAt;
  if (stoppedAt != null && now - stoppedAt < (c.stopLossCooldownHours ?? 24) * 3600e3) {
    reasons.push(`stopped out of this token in the last ${c.stopLossCooldownHours ?? 24} hours`);
  }
  if (book.dayStartEquity > 0 && book.dailyPnl <= -book.dayStartEquity * c.dailyLossLimitPct) reasons.push("daily loss limit reached");
  if (reasons.length) return { allowed: false, reasons };
  const riskSize = (book.equity * Math.min(c.riskPerTradePct, c.maxRiskPerTradePct)) / c.stopLossPct;
  const positionCap = book.equity * c.maxPositionPct;
  const exposureRoom = book.equity * c.maxPortfolioExposurePct - book.positionsValue;
  const cashRoom = (state.cash - c.networkFeeUsd - c.priorityFeeUsd) / (1 + c.swapFeeBps / BPS);
  const notional = Math.min(riskSize, positionCap, exposureRoom, cashRoom);
  if (exposureRoom < c.minOrderUsd) return { allowed: false, reasons: ["max portfolio exposure reached"] };
  if (cashRoom < c.minOrderUsd) return { allowed: false, reasons: ["not enough cash"] };
  if (notional < c.minOrderUsd) return { allowed: false, reasons: ["size below minimum order"] };
  return { allowed: true, notional, reasons: [] };
}

export function evaluateExit(p, price, now, c) {
  if (p.stopPrice != null && price <= p.stopPrice) return { reason: "stop_loss", fraction: 1 };
  if (p.partialTaken && p.highWater != null && price <= p.highWater * (1 - p.trailingPct)) return { reason: "trailing_stop", fraction: 1 };
  if (p.takeProfitPrice != null && price >= p.takeProfitPrice) return { reason: "take_profit", fraction: 1 };
  if (!p.partialTaken && p.partialTakeProfitPrice != null && price >= p.partialTakeProfitPrice) {
    return { reason: "partial_take_profit", fraction: c.partialTakeProfitFraction };
  }
  if (p.openedAt != null && now - p.openedAt >= c.maxHoldingHours * 3600e3) return { reason: "max_holding", fraction: 1 };
  return null;
}

function applySell(state, p, fill, reason, now, quote) {
  recordOrder(state, now, {
    mint: p.mint,
    symbol: p.symbol,
    side: "sell",
    reason,
    status: fill.status,
    positionId: p.id,
    requestedNotional: null,
    filledQuantity: fill.quantity,
    averagePrice: fill.price,
    quotePrice: quote?.priceUsd ?? null,
    quoteAgeSeconds: quote?.ageSeconds ?? null,
    failureReason: null,
  });
  const released = fill.quantity >= p.quantity ? p.costBasis : usd((p.costBasis * fill.quantity) / p.quantity);
  const realized = usd(fill.notional - fill.fee - released);
  state.cash = usd(state.cash + fill.notional - fill.fee);
  p.quantity = fill.quantity >= p.quantity ? 0 : qtyFloor(p.quantity - fill.quantity);
  p.costBasis = usd(p.costBasis - released);
  p.realized = usd(p.realized + realized);
  p.fees = usd(p.fees + fill.fee);
  state.trades.unshift({
    id: state.nextId++,
    positionId: p.id,
    mint: p.mint,
    symbol: p.symbol,
    side: "sell",
    reason,
    price: fill.price,
    quantity: fill.quantity,
    notional: fill.notional,
    fee: fill.fee,
    slippage: fill.slippage,
    realized,
    at: now,
  });
  if (reason === "partial_take_profit") {
    p.partialTaken = true;
    p.stopPrice = Math.max(p.stopPrice ?? 0, p.entryPrice);
  }
  if (p.quantity <= 0) {
    p.status = "closed";
    p.closedAt = now;
    p.exitReason = reason;
  }
  logEvent(state, now, "exit", `${reason} ${p.symbol ?? p.mint.slice(0, 4)}: ${realized >= 0 ? "+" : ""}${realized.toFixed(2)} USD`);
}

export function closePosition(state, positionId, quote, now, reason = "manual") {
  const p = state.positions.find((x) => x.id === positionId && x.status === "open");
  if (!p) return { ok: false, reason: "position is not open" };
  const fill = simulateSell(p.quantity, quote, state.config);
  if (fill.status === "rejected") return { ok: false, reason: fill.reason };
  applySell(state, p, fill, reason, now, quote);
  recordPath(p, now, fill.price, true);
  return { ok: true, closed: p.status === "closed" };
}

function openPosition(state, signal, quote, now) {
  const c = state.config;
  const key = `${signal.mint}:${Math.floor(now / (c.entryCooldownMinutes * 60e3))}`;
  if (state.handled[key]) return { action: "already_handled" };
  const problem = quoteProblem(quote, c) ?? (quote.liquidityUsd < c.minLiquidityUsd ? "liquidity below minimum" : null);
  const sizing = problem ? { allowed: false, reasons: [problem] } : sizeEntry(state, signal.mint, now);
  if (!sizing.allowed) {
    const reason = sizing.reasons.join("; ");
    riskEvent(state, now, "entry_refused", reason, signal.mint);
    return { action: "refused", reason };
  }
  const fill = simulateBuy(sizing.notional, quote, c);
  state.handled[key] = true;
  const order = recordOrder(state, now, {
    mint: signal.mint,
    symbol: signal.symbol,
    side: "buy",
    reason: "entry",
    status: fill.status,
    positionId: null,
    requestedNotional: sizing.notional,
    filledQuantity: fill.quantity ?? 0,
    averagePrice: fill.price ?? null,
    quotePrice: quote.priceUsd,
    quoteAgeSeconds: quote.ageSeconds,
    failureReason: fill.status === "rejected" ? fill.reason : null,
  });
  if (fill.status === "rejected") {
    logEvent(state, now, "risk", `buy ${signal.symbol ?? ""} rejected: ${fill.reason}`);
    riskEvent(state, now, "entry_failed", `simulated fill rejected: ${fill.reason}`, signal.mint);
    return { action: "rejected", reason: fill.reason };
  }
  const entryPrice = fill.notional / fill.quantity;
  const p = {
    id: state.nextId++,
    mint: signal.mint,
    symbol: signal.symbol,
    status: "open",
    quantity: fill.quantity,
    initialQuantity: fill.quantity,
    entryPrice,
    costBasis: usd(fill.notional + fill.fee),
    realized: 0,
    fees: fill.fee,
    stopPrice: entryPrice * (1 - c.stopLossPct),
    partialTakeProfitPrice: entryPrice * (1 + c.partialTakeProfitPct),
    takeProfitPrice: entryPrice * (1 + c.takeProfitPct),
    trailingPct: c.trailingStopPct,
    highWater: quote.priceUsd,
    partialTaken: false,
    lastPrice: quote.priceUsd,
    lastMarkedAt: now,
    openedAt: now,
    closedAt: null,
    exitReason: null,
    score: signal.score,
    entryCost: usd(fill.notional + fill.fee),
    entryFactors: Object.fromEntries((signal.factors ?? []).filter((f) => f.used).map((f) => [f.factor, f.score])),
    entryReasons: (signal.reasons ?? []).slice(0, 6),
    entryConfidence: signal.confidence ?? null,
    entrySafety: signal.safety ?? null,
    entryModelP: signal.model?.p ?? null,
    // Price path for the position chart: [unix seconds, price], see recordPath.
    path: [[Math.floor(now / 1000), quote.priceUsd]],
  };
  order.positionId = p.id;
  state.cash = usd(state.cash - fill.notional - fill.fee);
  state.positions.unshift(p);
  state.trades.unshift({
    id: state.nextId++,
    positionId: p.id,
    mint: p.mint,
    symbol: p.symbol,
    side: "buy",
    reason: "entry",
    price: fill.price,
    quantity: fill.quantity,
    notional: fill.notional,
    fee: fill.fee,
    slippage: fill.slippage,
    realized: null,
    at: now,
  });
  logEvent(state, now, "entry", `bought ${p.symbol ?? p.mint.slice(0, 4)} for ${fill.notional.toFixed(2)} USD (score ${signal.score})`);
  return { action: "opened", positionId: p.id };
}

/** Mark open positions and run their exits. `quoteOf(mint)` gives the latest quote. */
export function runExits(state, quoteOf, now, options = {}) {
  const c = state.config;
  const exits = [];
  for (const p of state.positions.filter((x) => x.status === "open")) {
    const quote = quoteOf(p.mint);
    const problem = quoteProblem(quote, c);
    if (problem && options.quiet) continue; // fast checks skip tokens without a fresh price; the full pass reports them
    if (problem) {
      riskEvent(state, now, "exit_deferred", `cannot evaluate exits: ${problem}`, p.mint);
      exits.push({ id: p.id, action: "deferred", reason: problem });
      continue;
    }
    p.lastPrice = quote.priceUsd;
    p.lastMarkedAt = now;
    p.highWater = Math.max(p.highWater ?? 0, quote.priceUsd);
    if (options.path) recordPath(p, now, quote.priceUsd);
    const decision = evaluateExit(p, quote.priceUsd, now, c);
    if (!decision) continue;
    const qty = decision.fraction < 1 ? qtyFloor(p.quantity * decision.fraction) : p.quantity;
    const fill = simulateSell(qty, quote, c);
    if (fill.status === "rejected") {
      logEvent(state, now, "risk", `${decision.reason} sell rejected: ${fill.reason}`);
      riskEvent(state, now, "exit_failed", `${decision.reason} sell rejected: ${fill.reason}`, p.mint);
      exits.push({ id: p.id, action: "rejected", reason: fill.reason });
      continue;
    }
    applySell(state, p, fill, decision.reason, now, quote);
    if (options.path) recordPath(p, now, fill.price, true);
    exits.push({ id: p.id, action: decision.reason });
  }
  return exits;
}

const PATH_STEP_S = 60;
const PATH_MAX = 240;
const PATHS_KEPT_CLOSED = 40;

/**
 * One point a minute (plus every sale) for the position chart. Past 240
 * points every other point is dropped, so a long hold keeps its whole shape
 * at a coarser step and the stored state stays small.
 */
export function recordPath(p, now, price, force = false) {
  if (!(price > 0)) return;
  const t = Math.floor(now / 1000);
  // positions opened before paths existed start from their entry
  p.path ??= p.openedAt && p.entryPrice > 0 && Math.floor(p.openedAt / 1000) < t ? [[Math.floor(p.openedAt / 1000), p.entryPrice]] : [];
  const last = p.path[p.path.length - 1];
  if (last && t <= last[0]) {
    if (force) last[1] = price;
    return;
  }
  if (!force && last && t - last[0] < PATH_STEP_S) return;
  p.path.push([t, price]);
  if (p.path.length > PATH_MAX) p.path = p.path.filter((_, i) => i === 0 || i % 2 === 1 || i === p.path.length - 1);
}

/** Drops chart paths of older closed positions (the ledger itself is untouched). */
function prunePaths(state) {
  let closed = 0;
  for (const p of state.positions) {
    if (p.status !== "closed" || !p.path) continue;
    closed += 1;
    if (closed > PATHS_KEPT_CLOSED) delete p.path;
  }
}

/** Open paper positions for the BUY signals that pass every limit. */
export function runEntries(state, signals, quoteOf, now) {
  const c = state.config;
  const entries = [];
  const pause = (c.minMinutesBetweenEntries ?? 0) * 60e3;
  const paused = state.lastEntryAt != null && now - state.lastEntryAt < pause;
  let opened = 0;
  // Best score first; one buy at a time, then a pause before the next.
  const buys = signals.filter((x) => x.action === "BUY").sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  for (const s of paused ? [] : buys) {
    if (opened >= (c.maxEntriesPerCycle ?? Infinity)) break;
    const result = openPosition(state, s, quoteOf(s.mint), now);
    entries.push({ mint: s.mint, ...result });
    if (result.action === "opened") {
      opened += 1;
      state.lastEntryAt = now;
    }
  }
  // entry keys older than an hour can no longer block anything
  const bucketMs = state.config.entryCooldownMinutes * 60e3;
  const oldest = Math.floor((now - 3600e3) / bucketMs);
  for (const key of Object.keys(state.handled)) {
    if (Number(key.split(":")[1]) < oldest) delete state.handled[key];
  }
  return entries;
}

/**
 * One cycle: mark and exit open positions, score tokens, open entries.
 * `market` = { tokens: [{mint, symbol, priceUsd, liquidityUsd, volume24h,
 *   priceChange24h, marketCap, observedAt}], solPrice, authorities: {mint: {...}} }.
 * Mutates and returns `state`.
 */
export function runCycle(state, market, now) {
  const c = state.config;
  state.createdAt ??= now;
  const today = new Date(now).toISOString().slice(0, 10);
  if (!state.dayStart || state.dayStart.date !== today) state.dayStart = { date: today, equity: portfolio(state).equity };
  if (market.solPrice > 0) {
    state.solPrices.push({ at: now, price: market.solPrice });
    if (state.solPrices.length > 240) state.solPrices.splice(0, state.solPrices.length - 240);
  }
  Object.assign(state.authorities, market.authorities ?? {});
  const byMint = new Map(market.tokens.map((t) => [t.mint, t]));
  const quoteFor = (t) => ({
    priceUsd: t?.priceUsd ?? null,
    liquidityUsd: t?.liquidityUsd ?? null,
    ageSeconds: t?.observedAt != null ? Math.max(0, (now - t.observedAt) / 1000) : null,
  });

  const exits = state.status !== "stopped" ? runExits(state, (mint) => quoteFor(byMint.get(mint)), now, { path: true }) : [];
  prunePaths(state);

  const tradeable = market.tokens.filter((t) => (t.liquidityUsd ?? 0) >= 10000).length;
  const regime = marketRegime(state.solPrices.map((x) => x.price), tradeable);
  const signals = market.tokens
    .filter((t) => t.mint !== SOL_MINT)
    .map((t) => scoreToken(t, regime, state.authorities[t.mint], market.smartMoney?.[t.mint], state.strategy))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  if (market.model) applyModel(state, market, signals, regime, now);
  state.lastSignals = signals.slice(0, 60).map((x) => ({ ...x, at: now }));
  state.lastRegime = { ...regime, at: now, tradeableTokenCount: tradeable };
  state.lastTokens = market.tokens
    .filter((t) => t.mint !== SOL_MINT)
    .slice(0, 80)
    .map((t) => ({ ...t, signal: signals.find((x) => x.mint === t.mint) ?? null }));

  const entries = [];
  const preBook = portfolio(state);
  const lossLimit = preBook.dayStartEquity > 0 && preBook.dailyPnl <= -preBook.dayStartEquity * c.dailyLossLimitPct;
  if (state.status === "running" && lossLimit) {
    riskEvent(state, now, "daily_loss_limit", "daily loss limit reached; new entries disabled until the next UTC day", null);
  }
  if (state.status === "running" && state.strategyEnabled !== false && !lossLimit) {
    entries.push(...runEntries(state, signals, (mint) => quoteFor(byMint.get(mint)), now));
  }
  const book = portfolio(state);
  state.equityHistory.push({
    at: now,
    equity: book.equity,
    cash: book.cash,
    positionsValue: book.positionsValue,
    realized: book.realized,
    unrealized: book.unrealized,
    fees: book.fees,
    dailyPnl: book.dailyPnl,
    drawdownPct: book.drawdownPct,
    openPositions: book.openPositions,
  });
  if (state.equityHistory.length > 2000) state.equityHistory = state.equityHistory.filter((_, i) => i % 2 === 0);
  return { exits, entries, regime, signals, book };
}

/**
 * Adds the trained model's win chance to each signal (`signal.model`). With
 * the owner's model gate on, a BUY also needs the model to clear its
 * threshold; the model can only remove buys, never add them.
 */
export function applyModel(state, market, signals, regime, now) {
  const model = market.model;
  const byMint = new Map(market.tokens.map((t) => [t.mint, t]));
  for (const signal of signals) {
    const token = byMint.get(signal.mint);
    if (!token) continue;
    let p;
    try {
      p = predict(model, featuresFor(token, signal, state.authorities[signal.mint], market.smartMoney?.[signal.mint], regime, now));
    } catch {
      continue;
    }
    signal.model = { p: Math.round(p * 1e4) / 1e4, threshold: model.threshold, pass: p >= model.threshold };
    if (state.strategy?.modelGate && signal.action === "BUY" && !signal.model.pass) {
      signal.action = "WAIT";
      signal.reasons.push(`model gives ${Math.round(p * 100)}% chance; needs ${Math.round(model.threshold * 100)}%`);
    }
  }
}

export const SOL_MINT = "So11111111111111111111111111111111111111112";
