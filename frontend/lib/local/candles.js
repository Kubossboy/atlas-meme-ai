// Real OHLCV candles for a token's pool from GeckoTerminal's free public API
// (no key, about 30 requests a minute). Used for the position chart. Read
// only; nothing is invented: a missing pool or a failed request returns an
// error and the chart says so.

const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const TIMEFRAMES = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1] };
const CANDLE_TTL_MS = 30_000;
const POOL_TTL_MS = 6 * 3600e3;

async function getJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (response.status === 429) throw new Error("GeckoTerminal rate limit, try again in a minute");
    if (!response.ok) throw new Error(`GeckoTerminal HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Pool address from a DexScreener pair URL (https://dexscreener.com/solana/<pair>). */
export function poolFromPairUrl(url) {
  const match = typeof url === "string" ? url.match(/dexscreener\.com\/solana\/([1-9A-HJ-NP-Za-km-z]{32,44})/i) : null;
  return match ? match[1] : null;
}

/** GeckoTerminal ohlcv_list ([ts, o, h, l, c, v], newest first) as ascending candles. */
export function candlesFromOhlcv(list) {
  const out = [];
  for (const row of Array.isArray(list) ? list : []) {
    const [time, open, high, low, close, volume] = row.map(Number);
    if (![time, open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    out.push({ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 });
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((c, i) => i === 0 || c.time !== out[i - 1].time);
}

/**
 * Candles for `mint` around a position: { pool, timeframe, candles }.
 * `cache` (mutated, optional) keeps pools and recent responses.
 */
export async function fetchCandles(mint, { pairUrl = null, timeframe = "5m", from = null, to = null, cache = {} } = {}) {
  const tf = TIMEFRAMES[timeframe] ? timeframe : "5m";
  const now = Date.now();
  cache.pools ??= {};
  cache.candles ??= {};
  let pool = poolFromPairUrl(pairUrl) ?? (cache.pools[mint] && now - cache.pools[mint].at < POOL_TTL_MS ? cache.pools[mint].pool : null);
  if (!pool) {
    const body = await getJson(`${GT}/tokens/${mint}/pools?page=1`);
    pool = body?.data?.[0]?.attributes?.address ?? null;
    if (!pool) throw new Error("no pool found for this token");
  }
  cache.pools[mint] = { pool, at: now };
  const [unit, aggregate] = TIMEFRAMES[tf];
  const before = to ? Math.floor(to / 1000) + aggregate * (unit === "hour" ? 3600 : 60) * 5 : null;
  const key = `${pool}:${tf}:${before ?? "now"}`;
  const hit = cache.candles[key];
  if (hit && now - hit.at < CANDLE_TTL_MS) return hit.value;
  const params = new URLSearchParams({ aggregate: String(aggregate), limit: "300", currency: "usd", token: mint });
  if (before && before < now / 1000) params.set("before_timestamp", String(before));
  const body = await getJson(`${GT}/pools/${pool}/ohlcv/${unit}?${params}`);
  let candles = candlesFromOhlcv(body?.data?.attributes?.ohlcv_list);
  if (from) {
    const start = Math.floor(from / 1000) - aggregate * (unit === "hour" ? 3600 : 60) * 40;
    candles = candles.filter((c) => c.time >= start);
  }
  const value = { pool, timeframe: tf, candles };
  for (const [k, v] of Object.entries(cache.candles)) if (now - v.at > CANDLE_TTL_MS) delete cache.candles[k];
  cache.candles[key] = { at: now, value };
  return value;
}
