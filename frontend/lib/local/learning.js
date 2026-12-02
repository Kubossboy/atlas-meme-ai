// Self-learning strategy loop (paper only). Three parts:
//
// 1. Shadow strategies: a champion (a copy of the live strategy) and five
//    challengers paper-trade the same market in their own books, each with
//    its own factor weights, BUY score, and exits.
// 2. Daily selection: every 24 hours each book is scored on the last 7 days
//    (return minus half the max drawdown). A challenger replaces the live
//    strategy only with 30+ closed trades, 3+ days of age, a positive return,
//    and a clear lead over the champion; the live strategy then moves one
//    small step toward it. The worst challenger is replaced by a mutation
//    of the best one.
// 3. Learning from losses: every entry stores its factor scores. Across all
//    books, factors whose scores line up with losing trades lose weight, and
//    factors that line up with winners gain weight (30+ trades, small steps).
//
// Hard limits never change: risk per trade, exposure, daily loss limit,
// minimum liquidity, safety >= 55, confidence >= 0.6, and paper-only
// execution. Nothing here can sign or send a transaction.

import { featuresFor } from "./dataset.js";
import {
  DEFAULT_BUY_SCORE,
  SOL_MINT,
  WEIGHTS,
  portfolio,
  runEntries,
  runExits,
  scoreToken,
} from "./engine.js";
import { predict } from "./model.js";

export const EVALUATE_EVERY_MS = 24 * 3600e3;
export const WINDOW_MS = 7 * 24 * 3600e3;
export const MIN_TRADES = 30;
export const MIN_AGE_MS = 3 * 24 * 3600e3;
export const MIN_LEAD = 0.02; // fitness points (2% of equity)
const SNAPSHOT_MS = 3600e3;
const MAX_CLOSED = 120;
const MAX_TRADES = 60;
const MAX_HISTORY = 60;
const CHALLENGERS = 5;

export const BOUNDS = Object.freeze({
  weight: [0.05, 0.4],
  buyScore: [60, 85],
  stopLossPct: [0.08, 0.3],
  takeProfitPct: [0.4, 2],
  partialTakeProfitPct: [0.15, 0.6],
  trailingStopPct: [0.1, 0.35],
});
/** Largest change one promotion may make (weights: 0.05 before they are renormalized to their fixed total). */
export const STEP = Object.freeze({ weight: 0.05, buyScore: 5, relative: 0.2 });
const EXIT_KEYS = ["stopLossPct", "takeProfitPct", "partialTakeProfitPct", "trailingStopPct"];

const clamp = (x, [lo, hi]) => Math.max(lo, Math.min(hi, x));
const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/** The live strategy's tunable parameters. */
export function liveParams(state) {
  const c = state.config;
  return {
    weights: { ...(state.strategy?.weights ?? WEIGHTS) },
    buyScore: state.strategy?.buyScore ?? DEFAULT_BUY_SCORE,
    stopLossPct: c.stopLossPct,
    takeProfitPct: c.takeProfitPct,
    partialTakeProfitPct: c.partialTakeProfitPct,
    trailingStopPct: c.trailingStopPct,
  };
}

/** Clamp every parameter into its bounds; keep the weight total fixed. */
export function sanitize(params, total = sumWeights(WEIGHTS)) {
  const weights = {};
  for (const key of Object.keys(WEIGHTS)) weights[key] = clamp(params.weights?.[key] ?? WEIGHTS[key], BOUNDS.weight);
  const scale = total / sumWeights(weights);
  for (const key of Object.keys(weights)) weights[key] = round(clamp(weights[key] * scale, BOUNDS.weight));
  const out = { weights, buyScore: Math.round(clamp(params.buyScore ?? DEFAULT_BUY_SCORE, BOUNDS.buyScore)) };
  for (const key of EXIT_KEYS) out[key] = round(clamp(params[key], BOUNDS[key]));
  if (out.partialTakeProfitPct >= out.takeProfitPct) out.partialTakeProfitPct = round(out.takeProfitPct / 2);
  return out;
}

function sumWeights(weights) {
  return Object.values(weights).reduce((a, b) => a + b, 0);
}

/** Move `from` toward `to` by at most one step per parameter. */
export function stepToward(from, to) {
  const weights = {};
  for (const key of Object.keys(WEIGHTS)) {
    const a = from.weights[key];
    const b = to.weights[key];
    weights[key] = a + Math.max(-STEP.weight, Math.min(STEP.weight, b - a));
  }
  const out = { weights, buyScore: from.buyScore + Math.max(-STEP.buyScore, Math.min(STEP.buyScore, to.buyScore - from.buyScore)) };
  for (const key of EXIT_KEYS) {
    const limit = from[key] * STEP.relative;
    out[key] = from[key] + Math.max(-limit, Math.min(limit, to[key] - from[key]));
  }
  return sanitize(out);
}

/** A random variation of `params` (rng returns [0, 1)). */
export function mutate(params, rng = Math.random) {
  const jitter = (scale) => (rng() * 2 - 1) * scale;
  const weights = {};
  for (const key of Object.keys(WEIGHTS)) weights[key] = params.weights[key] * (1 + jitter(0.35));
  const out = { weights, buyScore: params.buyScore + Math.round(jitter(6)) };
  for (const key of EXIT_KEYS) out[key] = params[key] * (1 + jitter(0.3));
  return sanitize(out);
}

function seedChallengers(base) {
  const w = base.weights;
  return [
    ["Smart money first", { ...base, weights: { ...w, smart_money: 0.4, onchain_momentum: 0.15 } }],
    ["Momentum", { ...base, weights: { ...w, onchain_momentum: 0.3, trading_activity: 0.2 } }],
    ["Safety first", { ...base, weights: { ...w, token_safety: 0.3 }, buyScore: base.buyScore + 5 }],
    ["Tight exits", { ...base, stopLossPct: 0.1, takeProfitPct: 0.6, partialTakeProfitPct: 0.2, trailingStopPct: 0.12 }],
    ["Wide exits", { ...base, stopLossPct: 0.22, takeProfitPct: 1.5, partialTakeProfitPct: 0.45, trailingStopPct: 0.3 }],
  ].map(([name, params]) => [name, sanitize(params)]);
}

function newBook(state, params, now) {
  const capital = state.startingCapital;
  return {
    config: { ...state.config, ...exitConfig(params) },
    cash: capital,
    startingCapital: capital,
    positions: [],
    trades: [],
    orders: [],
    riskEvents: [],
    log: [],
    handled: {},
    equityHistory: [],
    snapshots: [{ at: now, equity: capital }],
    dayStart: null,
    nextId: 1,
  };
}

function exitConfig(params) {
  return Object.fromEntries(EXIT_KEYS.map((key) => [key, params[key]]));
}

function newVariant(state, id, name, params, now, origin) {
  return { id, name, origin, params, createdAt: now, book: newBook(state, params, now) };
}

/** Create the learning state on first use (or after a restore without it). */
export function ensureLearning(state, now) {
  if (state.learning?.variants?.length) return state.learning;
  const base = sanitize(liveParams(state));
  const variants = [newVariant(state, 1, "Champion (live copy)", base, now, "live")];
  seedChallengers(base).forEach(([name, params], i) => variants.push(newVariant(state, i + 2, name, params, now, "seed")));
  state.learning = {
    enabled: true,
    generation: 1,
    nextVariantId: variants.length + 1,
    createdAt: now,
    lastEvaluatedAt: now,
    variants,
    history: [],
    factorStats: {},
    lastEvaluation: null,
  };
  return state.learning;
}

function trimBook(book) {
  const open = book.positions.filter((p) => p.status === "open");
  const closed = book.positions.filter((p) => p.status !== "open").slice(0, MAX_CLOSED);
  book.positions = [...open, ...closed];
  if (book.trades.length > MAX_TRADES) book.trades.length = MAX_TRADES;
  book.orders.length = Math.min(book.orders.length, 10);
  book.riskEvents.length = Math.min(book.riskEvents.length, 10);
  book.log.length = Math.min(book.log.length, 10);
  book.equityHistory = [];
}

/**
 * Run every shadow book for one market snapshot. Uses the regime and
 * authorities the live cycle just computed (state.lastRegime, state.authorities).
 */
export function runShadows(state, market, now) {
  const learning = ensureLearning(state, now);
  const regime = state.lastRegime;
  if (!regime) return;
  const byMint = new Map(market.tokens.map((t) => [t.mint, t]));
  const quoteOf = (mint) => {
    const t = byMint.get(mint);
    return {
      priceUsd: t?.priceUsd ?? null,
      liquidityUsd: t?.liquidityUsd ?? null,
      ageSeconds: t?.observedAt != null ? Math.max(0, (now - t.observedAt) / 1000) : null,
    };
  };
  const tokens = market.tokens.filter((t) => t.mint !== SOL_MINT);
  // the champion always mirrors the live settings, including manual edits
  const champion = learning.variants.find((v) => v.origin === "live");
  if (champion) {
    champion.params = sanitize(liveParams(state));
    champion.book.config = { ...state.config, ...exitConfig(champion.params) };
  }
  const today = new Date(now).toISOString().slice(0, 10);
  for (const v of learning.variants) {
    const book = v.book;
    if (!book.dayStart || book.dayStart.date !== today) book.dayStart = { date: today, equity: portfolio(book).equity };
    runExits(book, quoteOf, now);
    const signals = tokens.map((t) => scoreToken(t, regime, state.authorities[t.mint], market.smartMoney?.[t.mint], v.params));
    const pre = portfolio(book);
    const lossLimit = pre.dayStartEquity > 0 && pre.dailyPnl <= -pre.dayStartEquity * book.config.dailyLossLimitPct;
    if (!lossLimit) runEntries(book, signals, quoteOf, now);
    const last = book.snapshots[book.snapshots.length - 1];
    if (!last || now - last.at >= SNAPSHOT_MS) {
      book.snapshots.push({ at: now, equity: round(portfolio(book).equity, 2) });
      if (book.snapshots.length > 24 * 8) book.snapshots.splice(0, book.snapshots.length - 24 * 8);
    }
    trimBook(book);
  }
  if (market.model) runModelBook(state, market, tokens, regime, quoteOf, now);
}

/**
 * The model's own shadow book: live exits and risk limits, but it buys when
 * the trained model clears its threshold (and the token passes the fixed
 * safety rules: safety >= 55, tradeable regime, not up 100%+, not AVOID).
 * A new model version starts a fresh book so each version is judged alone.
 */
export function runModelBook(state, market, tokens, regime, quoteOf, now) {
  const learning = state.learning;
  const model = market.model;
  const version = model.version ?? model.created_at ?? "model";
  if (!learning.model || learning.model.version !== version) {
    learning.model = { version, startedAt: now, book: newBook(state, sanitize(liveParams(state)), now) };
  }
  const book = learning.model.book;
  book.config = { ...state.config, ...exitConfig(sanitize(liveParams(state))) };
  const today = new Date(now).toISOString().slice(0, 10);
  if (!book.dayStart || book.dayStart.date !== today) book.dayStart = { date: today, equity: portfolio(book).equity };
  runExits(book, quoteOf, now);
  // The live cycle already scored these tokens with the model (engine.js applyModel); reuse that.
  const live = new Map((state.lastSignals ?? []).map((x) => [x.mint, x]));
  const signals = tokens.map((t) => {
    const scored = live.get(t.mint);
    const base = scored ?? scoreToken(t, regime, state.authorities[t.mint], market.smartMoney?.[t.mint], state.strategy);
    const p = scored?.model?.p ?? predict(model, featuresFor(t, base, state.authorities[t.mint], market.smartMoney?.[t.mint], regime, now));
    const allowed = regime.recommendation !== "NO TRADE" && !base.risk.extreme && base.safety >= 55 && base.action !== "AVOID";
    return { ...base, action: allowed && p >= model.threshold ? "BUY" : "WAIT", model: { p: round(p), threshold: model.threshold } };
  });
  const pre = portfolio(book);
  const lossLimit = pre.dayStartEquity > 0 && pre.dailyPnl <= -pre.dayStartEquity * book.config.dailyLossLimitPct;
  if (!lossLimit) runEntries(book, signals, quoteOf, now);
  const last = book.snapshots[book.snapshots.length - 1];
  if (!last || now - last.at >= SNAPSHOT_MS) {
    book.snapshots.push({ at: now, equity: round(portfolio(book).equity, 2) });
    if (book.snapshots.length > 24 * 8) book.snapshots.splice(0, book.snapshots.length - 24 * 8);
  }
  trimBook(book);
}

/** 7-day statistics of one book. */
export function bookStats(book, now, windowMs = WINDOW_MS) {
  const since = now - windowMs;
  const closed = book.positions.filter((p) => p.status === "closed" && (p.closedAt ?? 0) >= since);
  const wins = closed.filter((p) => p.realized > 0).length;
  const equityNow = portfolio(book).equity;
  const series = [...book.snapshots.filter((x) => x.at >= since).map((x) => x.equity), equityNow];
  const start = book.snapshots.find((x) => x.at >= since)?.equity ?? book.startingCapital;
  const ret = start > 0 ? equityNow / start - 1 : 0;
  let peak = series[0] ?? equityNow;
  let maxDrawdown = 0;
  for (const value of series) {
    peak = Math.max(peak, value);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak);
  }
  return {
    closedTrades: closed.length,
    wins,
    winRate: closed.length ? wins / closed.length : null,
    realized: round(closed.reduce((a, p) => a + p.realized, 0), 2),
    equity: round(equityNow, 2),
    return: round(ret),
    maxDrawdown: round(maxDrawdown),
    fitness: round(ret - 0.5 * maxDrawdown),
  };
}

function pearson(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  return vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
}

/**
 * Per factor, the correlation between its score at entry and the trade's
 * return, over closed positions of the live book and every shadow book.
 */
export function factorStats(state, now, windowMs = 2 * WINDOW_MS) {
  const since = now - windowMs;
  const books = [state, ...(state.learning?.variants ?? []).map((v) => v.book)];
  const samples = books.flatMap((b) =>
    b.positions.filter((p) => p.status === "closed" && (p.closedAt ?? 0) >= since && p.entryFactors && p.entryCost > 0),
  );
  const out = {};
  for (const factor of Object.keys(WEIGHTS)) {
    const rows = samples.filter((p) => p.entryFactors[factor] != null);
    const returns = rows.map((p) => p.realized / p.entryCost);
    const winners = rows.filter((p) => p.realized > 0);
    const losers = rows.filter((p) => p.realized <= 0);
    const avg = (list) => (list.length ? round(list.reduce((a, p) => a + p.entryFactors[factor], 0) / list.length, 1) : null);
    out[factor] = {
      samples: rows.length,
      correlation: rows.length >= 2 ? round(pearson(rows.map((p) => p.entryFactors[factor]), returns), 3) : null,
      avgScoreWinners: avg(winners),
      avgScoreLosers: avg(losers),
    };
  }
  return out;
}

/** Weights nudged by factor evidence: at most ±10% each, only with 30+ samples. */
export function nudgeWeights(weights, stats) {
  const next = { ...weights };
  const changes = [];
  for (const [factor, row] of Object.entries(stats)) {
    if (row.samples < MIN_TRADES || row.correlation == null || Math.abs(row.correlation) < 0.1) continue;
    const factorChange = Math.max(-0.1, Math.min(0.1, 0.5 * row.correlation));
    next[factor] = weights[factor] * (1 + factorChange);
    changes.push(`${factor} ${factorChange > 0 ? "+" : ""}${Math.round(factorChange * 100)}%`);
  }
  return { weights: next, changes };
}

function applyLive(state, params) {
  state.strategy = { ...(state.strategy ?? {}), weights: { ...params.weights }, buyScore: params.buyScore };
  for (const key of EXIT_KEYS) state.config[key] = params[key];
}

function record(learning, now, entry) {
  learning.nextHistoryId = (learning.nextHistoryId ?? 0) + 1;
  const row = { id: learning.nextHistoryId, at: now, ...entry };
  learning.history.unshift(row);
  if (learning.history.length > MAX_HISTORY) learning.history.length = MAX_HISTORY;
  return row;
}

/**
 * The daily step: score every book, maybe promote, learn factor weights,
 * replace the worst challenger. `force` runs it before 24 hours have passed.
 */
export function evaluate(state, now, { rng = Math.random, force = false } = {}) {
  const learning = ensureLearning(state, now);
  if (!force && now - learning.lastEvaluatedAt < EVALUATE_EVERY_MS) return null;
  learning.lastEvaluatedAt = now;
  learning.generation += 1;
  const scored = learning.variants.map((v) => ({ v, stats: bookStats(v.book, now) }));
  for (const { v, stats } of scored) v.stats = stats;
  const champion = scored.find((x) => x.v.origin === "live");
  const challengers = scored.filter((x) => x.v.origin !== "live").sort((a, b) => b.stats.fitness - a.stats.fitness);
  const best = challengers[0];
  const before = sanitize(liveParams(state));
  let after = before;
  const notes = [];

  const eligible =
    best &&
    best.stats.closedTrades >= MIN_TRADES &&
    now - best.v.createdAt >= MIN_AGE_MS &&
    best.stats.return > 0 &&
    best.stats.fitness >= (champion?.stats.fitness ?? 0) + MIN_LEAD;
  if (eligible) {
    after = stepToward(after, best.v.params);
    notes.push(`moved toward "${best.v.name}" (7-day fitness ${best.stats.fitness} vs champion ${champion?.stats.fitness ?? "n/a"})`);
  } else if (best) {
    const why = [];
    if (best.stats.closedTrades < MIN_TRADES) why.push(`best challenger has ${best.stats.closedTrades}/${MIN_TRADES} closed trades`);
    if (now - best.v.createdAt < MIN_AGE_MS) why.push("best challenger is younger than 3 days");
    if (best.stats.return <= 0) why.push("best challenger is not profitable");
    if (best.stats.fitness < (champion?.stats.fitness ?? 0) + MIN_LEAD) why.push("lead over the champion is too small");
    notes.push(`no promotion: ${why.join("; ")}`);
  }

  const stats = factorStats(state, now);
  learning.factorStats = stats;
  const nudge = nudgeWeights(after.weights, stats);
  if (nudge.changes.length) {
    after = sanitize({ ...after, weights: nudge.weights });
    notes.push(`factor learning: ${nudge.changes.join(", ")}`);
  } else {
    notes.push(`factor learning: waiting for ${MIN_TRADES} closed trades per factor`);
  }

  const changed = JSON.stringify(after) !== JSON.stringify(before);
  if (changed && learning.enabled) {
    applyLive(state, after);
    champion.v.params = after;
    champion.v.book.config = { ...champion.v.book.config, ...exitConfig(after) };
  }

  // Replace the weakest challenger that has had a fair chance.
  const weakest = [...challengers]
    .reverse()
    .find((x) => x !== best && now - x.v.createdAt >= MIN_AGE_MS && (x.stats.closedTrades >= 10 || now - x.v.createdAt >= 2 * MIN_AGE_MS));
  if (weakest && best) {
    const id = learning.nextVariantId++;
    const replacement = newVariant(state, id, `Mutation #${id} of "${best.v.name}"`, mutate(best.v.params, rng), now, "mutation");
    learning.variants[learning.variants.indexOf(weakest.v)] = replacement;
    notes.push(`replaced "${weakest.v.name}" (fitness ${weakest.stats.fitness}) with a mutation of "${best.v.name}"`);
  }
  while (learning.variants.filter((v) => v.origin !== "live").length < CHALLENGERS && best) {
    const id = learning.nextVariantId++;
    learning.variants.push(newVariant(state, id, `Mutation #${id} of "${best.v.name}"`, mutate(best.v.params, rng), now, "mutation"));
  }

  const entry = {
    kind: changed ? (learning.enabled ? "applied" : "suggested") : "unchanged",
    before,
    after,
    notes,
  };
  const row = record(learning, now, entry);
  learning.lastEvaluation = row;
  return row;
}

/** Owner action: put the live strategy back to a history entry's "before". */
export function revert(state, historyId, now) {
  const learning = ensureLearning(state, now);
  const entry = learning.history.find((h) => h.id === historyId);
  if (!entry) return null;
  const before = sanitize(liveParams(state));
  applyLive(state, entry.before);
  const champion = learning.variants.find((v) => v.origin === "live");
  if (champion) {
    champion.params = entry.before;
    champion.book.config = { ...champion.book.config, ...exitConfig(entry.before) };
  }
  record(learning, now, { kind: "reverted", before, after: entry.before, notes: [`owner reverted change #${historyId}`] });
  return entry.before;
}

/** One pass: shadows every cycle, the evaluation once a day. */
export function learningStep(state, market, now, rng = Math.random) {
  runShadows(state, market, now);
  return evaluate(state, now, { rng });
}
