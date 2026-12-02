// Dataset for ATLAS's own prediction model. Every few minutes each liquid
// token is recorded with the facts the engine saw (features), then followed
// for an hour to learn what happened next (labels). Samples come from every
// scored token, bought or not, so the model also learns from tokens the bot
// skipped and from rugs. Only observed values are stored; missing data stays
// null. Nothing here trades.

export const SAMPLE_EVERY_MS = 5 * 60_000; // per token
export const HORIZON_MS = 60 * 60_000;
/** Label thresholds: a win is +20% reached before -15% within the horizon. */
export const WIN_UP = 0.2;
export const LOSS_DOWN = 0.15;
const CHECKPOINTS = [5, 15, 30, 60]; // minutes
const MAX_PENDING = 1200; // keeps the stored pending list under the 2 MB value limit
const MIN_LIQUIDITY = 10_000;

const REGIMES = { "strong market": 2, neutral: 1, "high-volatility": 0, "weak market": -1, "low-liquidity": -2, "insufficient data": null };

/** Feature names in a fixed order; the trained model refers to them by name. */
export const FEATURES = [
  "log_liquidity",
  "log_volume24h",
  "log_market_cap",
  "turnover24h",
  "price_change_5m",
  "price_change_1h",
  "price_change_6h",
  "price_change_24h",
  "log_volume5m",
  "log_volume1h",
  "buys_5m",
  "sells_5m",
  "buy_ratio_5m",
  "buys_1h",
  "sells_1h",
  "buy_ratio_1h",
  "pair_age_hours",
  "mint_authority",
  "freeze_authority",
  "top_holders_pct",
  "log_holders",
  "organic_score",
  "smart_buyers",
  "smart_sellers",
  "smart_last_buy_min",
  "regime",
  "sol_return",
  "score",
  "confidence",
  "safety",
  "f_onchain_momentum",
  "f_token_safety",
  "f_market",
  "f_trading_activity",
  "f_smart_money",
  "hour_utc",
  "from_jupiter",
];

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const log10p = (v) => (num(v) == null || v < 0 ? null : Math.round(Math.log10(1 + v) * 1e4) / 1e4);
const flag = (v) => (v === true ? 1 : v === false ? 0 : null);
const ratio = (a, b) => (num(a) == null || num(b) == null || a + b === 0 ? null : Math.round((a / (a + b)) * 1e4) / 1e4);
const r4 = (v) => (num(v) == null ? null : Math.round(v * 1e4) / 1e4);

/**
 * The model's input for one token. Used both when recording samples and when
 * the model scores a live token, so training and use always see the same facts.
 */
export function featuresFor(token, signal, authorities, smart, regime, now) {
  const a = authorities ?? {};
  const factor = (name) => num(signal?.factors?.find((f) => f.factor === name)?.score);
  const turnover = num(token.volume24h) != null && num(token.liquidityUsd) ? token.volume24h / token.liquidityUsd : null;
  return {
    log_liquidity: log10p(token.liquidityUsd),
    log_volume24h: log10p(token.volume24h),
    log_market_cap: log10p(token.marketCap),
    turnover24h: r4(turnover),
    price_change_5m: num(token.priceChange5m),
    price_change_1h: num(token.priceChange1h),
    price_change_6h: num(token.priceChange6h),
    price_change_24h: num(token.priceChange24h),
    log_volume5m: log10p(token.volume5m),
    log_volume1h: log10p(token.volume1h),
    buys_5m: num(token.buys5m),
    sells_5m: num(token.sells5m),
    buy_ratio_5m: ratio(token.buys5m, token.sells5m),
    buys_1h: num(token.buys1h),
    sells_1h: num(token.sells1h),
    buy_ratio_1h: ratio(token.buys1h, token.sells1h),
    pair_age_hours: num(token.pairCreatedAt) ? r4((now - token.pairCreatedAt) / 3600e3) : null,
    mint_authority: flag(a.mintAuthorityActive),
    freeze_authority: flag(a.freezeAuthorityActive),
    top_holders_pct: num(a.holderTopPct),
    log_holders: log10p(token.holderCount ?? a.holderCount),
    organic_score: num(token.organicScore ?? a.organicScore),
    smart_buyers: smart ? smart.buyers : 0,
    smart_sellers: smart ? smart.sellers : 0,
    smart_last_buy_min: smart?.lastBuyAt ? r4((now - smart.lastBuyAt) / 60e3) : null,
    regime: regime ? (REGIMES[regime.regime] ?? null) : null,
    sol_return: r4(regime?.solReturn),
    score: num(signal?.score),
    confidence: num(signal?.confidence),
    safety: num(signal?.safety),
    f_onchain_momentum: factor("onchain_momentum"),
    f_token_safety: factor("token_safety"),
    f_market: factor("market"),
    f_trading_activity: factor("trading_activity"),
    f_smart_money: factor("smart_money"),
    hour_utc: new Date(now).getUTCHours(),
    from_jupiter: token.source === "jupiter" ? 1 : 0,
  };
}

export function newDataset() {
  return { pending: [], lastSampleAt: {}, done: [], nextId: 1, stats: { recorded: 0, labeled: 0, stale: 0 } };
}

/** Records a sample for each liquid token not sampled in the last 5 minutes. */
export function recordSamples(ds, snapshot, signals, regime, authorities, now) {
  const byMint = new Map((signals ?? []).map((x) => [x.mint, x]));
  let added = 0;
  for (const token of snapshot.tokens ?? []) {
    if (!token?.mint || !(token.priceUsd > 0) || (token.liquidityUsd ?? 0) < MIN_LIQUIDITY) continue;
    if (token.mint in ds.lastSampleAt && now - ds.lastSampleAt[token.mint] < SAMPLE_EVERY_MS) continue;
    if (ds.pending.length >= MAX_PENDING) break;
    ds.lastSampleAt[token.mint] = now;
    const signal = byMint.get(token.mint);
    ds.pending.push({
      id: ds.nextId++,
      mint: token.mint,
      symbol: token.symbol ?? null,
      at: now,
      price: token.priceUsd,
      action: signal?.action ?? null,
      x: featuresFor(token, signal, authorities?.[token.mint], snapshot.smartMoney?.[token.mint], regime, now),
      // label state
      hi: 0,
      lo: 0,
      first: null,
      firstAt: null,
      lastAt: now,
      last: 0,
      r: {},
    });
    added += 1;
  }
  for (const [mint, at] of Object.entries(ds.lastSampleAt)) if (now - at > HORIZON_MS) delete ds.lastSampleAt[mint];
  ds.stats.recorded += added;
  return added;
}

/**
 * Follows pending samples with the latest prices ({ mint: priceUsd }) and
 * moves finished ones (older than the horizon) to `ds.done` with labels:
 * y = 1 when +20% came before -15%, returns at 5/15/30/60 minutes, the best
 * and worst move, and `stale` when the last price is older than 10 minutes.
 */
export function updateLabels(ds, prices, now) {
  const still = [];
  for (const s of ds.pending) {
    const price = prices[s.mint];
    const age = now - s.at;
    if (price > 0 && age <= HORIZON_MS + 120_000) {
      const ret = price / s.price - 1;
      s.hi = Math.max(s.hi, ret);
      s.lo = Math.min(s.lo, ret);
      s.last = ret;
      s.lastAt = now;
      if (!s.first && ret >= WIN_UP) [s.first, s.firstAt] = ["up", now];
      if (!s.first && ret <= -LOSS_DOWN) [s.first, s.firstAt] = ["down", now];
      for (const minutes of CHECKPOINTS) if (s.r[minutes] == null && age >= minutes * 60_000) s.r[minutes] = r4(ret);
    }
    if (age < HORIZON_MS) {
      still.push(s);
      continue;
    }
    const stale = now - s.lastAt > 10 * 60_000;
    ds.done.push({
      id: s.id,
      mint: s.mint,
      symbol: s.symbol,
      at: s.at,
      action: s.action,
      x: s.x,
      y: s.first === "up" ? 1 : 0,
      first: s.first,
      minutesToFirst: s.firstAt ? Math.round((s.firstAt - s.at) / 60_000) : null,
      max_up: r4(s.hi),
      max_down: r4(s.lo),
      r5: s.r[5] ?? null,
      r15: s.r[15] ?? null,
      r30: s.r[30] ?? null,
      r60: s.r[60] ?? r4(s.last),
      stale,
    });
    ds.stats.labeled += 1;
    if (stale) ds.stats.stale += 1;
  }
  ds.pending = still;
}

/** Mints still being followed that the snapshot did not price. */
export function unpricedMints(ds, tokens) {
  const priced = new Set((tokens ?? []).map((t) => t.mint));
  return [...new Set(ds.pending.map((s) => s.mint))].filter((m) => !priced.has(m));
}

/** Takes the finished samples out of the dataset (the caller stores them). */
export function takeDone(ds) {
  const rows = ds.done;
  ds.done = [];
  return rows;
}
