// Market data for ATLAS Lite, fetched straight from the browser. DexScreener
// and Jupiter allow browser requests (CORS) and need no API key. Nothing is
// invented: a token without a price or liquidity is skipped.

import { SOL_MINT } from "./engine.js";

const DEX = "https://api.dexscreener.com";
const JUP_PRICE = "https://api.jup.ag/price/v3";
// Token audit (mint/freeze authority, top-holder share). The public Solana RPC
// refuses browser requests, so Lite reads the same chain facts from Jupiter.
const JUP_TOKENS = "https://api.jup.ag/tokens/v2/search";
const AUTHORITY_TTL_MS = 6 * 3600e3;

async function getJson(url, init = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function solanaMints(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && x.chainId === "solana" && typeof x.tokenAddress === "string").map((x) => x.tokenAddress);
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Deepest Solana pool per base token. */
export function tokensFromPairs(pairs, observedAt) {
  const best = new Map();
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    if (!pair || pair.chainId !== "solana" || !pair.baseToken?.address) continue;
    const row = {
      mint: pair.baseToken.address,
      symbol: pair.baseToken.symbol ?? null,
      name: pair.baseToken.name ?? null,
      priceUsd: num(pair.priceUsd),
      liquidityUsd: num(pair.liquidity?.usd),
      volume24h: num(pair.volume?.h24),
      priceChange24h: num(pair.priceChange?.h24),
      marketCap: num(pair.marketCap ?? pair.fdv),
      pairUrl: pair.url ?? null,
      observedAt,
      // Short-term detail for the ML dataset (null when the provider omits it).
      priceChange5m: num(pair.priceChange?.m5),
      priceChange1h: num(pair.priceChange?.h1),
      priceChange6h: num(pair.priceChange?.h6),
      volume5m: num(pair.volume?.m5),
      volume1h: num(pair.volume?.h1),
      buys5m: num(pair.txns?.m5?.buys),
      sells5m: num(pair.txns?.m5?.sells),
      buys1h: num(pair.txns?.h1?.buys),
      sells1h: num(pair.txns?.h1?.sells),
      pairCreatedAt: num(pair.pairCreatedAt),
      source: "dexscreener",
    };
    const current = best.get(row.mint);
    if (!current || (row.liquidityUsd ?? 0) > (current.liquidityUsd ?? 0)) best.set(row.mint, row);
  }
  return [...best.values()].filter((t) => t.priceUsd != null);
}

async function discover() {
  const [profiles, boosts] = await Promise.allSettled([
    getJson(`${DEX}/token-profiles/latest/v1`),
    getJson(`${DEX}/token-boosts/top/v1`),
  ]);
  const mints = [
    ...(boosts.status === "fulfilled" ? solanaMints(boosts.value) : []),
    ...(profiles.status === "fulfilled" ? solanaMints(profiles.value) : []),
  ];
  if (profiles.status === "rejected" && boosts.status === "rejected") throw new Error("DexScreener discovery failed");
  return mints;
}

async function pairsFor(mints) {
  const out = [];
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    const pairs = await getJson(`${DEX}/tokens/v1/solana/${chunk.join(",")}`);
    out.push(...(Array.isArray(pairs) ? pairs : []));
  }
  return out;
}

async function solPrice(allowDex = true) {
  try {
    const body = await getJson(`${JUP_PRICE}?ids=${SOL_MINT}`);
    const price = num(body?.[SOL_MINT]?.usdPrice);
    if (price) return { price, source: "jupiter" };
  } catch {
    // fall back to DexScreener below
  }
  if (!allowDex) return { price: null, source: null };
  const pairs = await pairsFor([SOL_MINT]);
  const sol = tokensFromPairs(pairs, Date.now()).find((t) => t.mint === SOL_MINT);
  return { price: sol?.priceUsd ?? null, source: "dexscreener" };
}

function authorityFlag(disabled, value) {
  if (disabled === true) return false; // revoked
  if (value != null) return true; // an authority address is set
  return null; // unknown
}

/** Audit facts for up to 20 mints in one request. Missing data stays null. */
export function auditsFromJupiter(rows, checkedAt) {
  const out = {};
  for (const t of Array.isArray(rows) ? rows : []) {
    if (!t || typeof t.id !== "string") continue;
    const audit = t.audit ?? {};
    const top = num(audit.topHoldersPercentage);
    out[t.id] = {
      mintAuthorityActive: authorityFlag(audit.mintAuthorityDisabled, t.mintAuthority),
      freezeAuthorityActive: authorityFlag(audit.freezeAuthorityDisabled, t.freezeAuthority),
      holderTopPct: top == null ? null : top / 100,
      holderCount: num(t.holderCount),
      organicScore: num(t.organicScore),
      checkedAt,
    };
  }
  return out;
}

async function audits(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 20) {
    const rows = await getJson(`${JUP_TOKENS}?query=${mints.slice(i, i + 20).join(",")}`);
    Object.assign(out, auditsFromJupiter(rows, Date.now()));
  }
  return out;
}

const DISCOVERY_MS = 5 * 60e3;
const DEX_BACKOFF_MS = 3 * 60e3;
const CACHE_TTL_MS = 30 * 60e3;

/** Jupiter prices for up to 50 mints per request: { mint: usdPrice }. */
export async function jupiterPrices(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 50) {
    const body = await getJson(`${JUP_PRICE}?ids=${mints.slice(i, i + 50).join(",")}`);
    for (const [mint, row] of Object.entries(body ?? {})) {
      const price = num(row?.usdPrice);
      if (price) out[mint] = price;
    }
  }
  return out;
}

const NOT_MEMES = new Set(["xstocks", "stocks", "rwa", "equities", "lst", "stablecoin"]);
const QUOTES = new Set([SOL_MINT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

const sumOrNull = (a, b) => (num(a) == null && num(b) == null ? null : (num(a) ?? 0) + (num(b) ?? 0));

/** A Jupiter tokens v2 row as a market row (24h change is already percent). */
export function tokenFromJupiter(t, observedAt) {
  const stats = t?.stats24h ?? {};
  const volume = num(stats.buyVolume) != null || num(stats.sellVolume) != null ? (num(stats.buyVolume) ?? 0) + (num(stats.sellVolume) ?? 0) : null;
  return {
    mint: t.id,
    symbol: t.symbol ?? null,
    name: t.name ?? null,
    priceUsd: num(t.usdPrice),
    liquidityUsd: num(t.liquidity),
    volume24h: volume,
    priceChange24h: num(stats.priceChange),
    marketCap: num(t.mcap ?? t.fdv),
    pairUrl: null,
    observedAt,
    priceChange5m: num(t.stats5m?.priceChange),
    priceChange1h: num(t.stats1h?.priceChange),
    priceChange6h: num(t.stats6h?.priceChange),
    volume5m: sumOrNull(t.stats5m?.buyVolume, t.stats5m?.sellVolume),
    volume1h: sumOrNull(t.stats1h?.buyVolume, t.stats1h?.sellVolume),
    buys5m: num(t.stats5m?.numBuys),
    sells5m: num(t.stats5m?.numSells),
    buys1h: num(t.stats1h?.numBuys),
    sells1h: num(t.stats1h?.numSells),
    pairCreatedAt: t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) || null : null,
    holderCount: num(t.holderCount),
    organicScore: num(t.organicScore),
    source: "jupiter",
  };
}

/** Jupiter rows for the given mints (20 per request). */
async function jupiterTokens(mints) {
  const rows = [];
  for (let i = 0; i < mints.length; i += 20) {
    const body = await getJson(`${JUP_TOKENS}?query=${mints.slice(i, i + 20).join(",")}`);
    rows.push(...(Array.isArray(body) ? body : []));
  }
  return rows;
}

/** Trending Solana tokens on Jupiter, without stocks, stablecoins and quote assets. */
async function jupiterTrending() {
  const body = await getJson("https://api.jup.ag/tokens/v2/toptrending/1h?limit=50");
  return (Array.isArray(body) ? body : [])
    .filter((t) => typeof t?.id === "string" && !QUOTES.has(t.id) && !(t.tags ?? []).some((tag) => NOT_MEMES.has(tag)))
    .map((t) => t.id);
}

const isRateLimit = (error) => /HTTP 429/.test(error?.message ?? "");

/**
 * One market snapshot. `keepMints` are open positions that must stay priced.
 * `known` is the cached authority map; up to `maxChecks` liquid tokens without
 * a recent check are looked up in Jupiter's token audit.
 *
 * `cache` (mutated, kept in the account state) holds the discovered mints,
 * the last DexScreener row per token, and a back-off time. Discovery runs at
 * most every 5 minutes. When DexScreener fails or rate-limits (HTTP 429,
 * common from shared Cloudflare IPs), discovery uses Jupiter's trending list
 * and token rows come from Jupiter's token data (price, liquidity, 24h volume
 * and change). If that fails too, Jupiter prices are applied to the last
 * DexScreener row (at most 30 minutes old). Nothing is invented.
 */
export async function fetchMarket(keepMints, known, maxChecks = 20, cache = {}) {
  const providers = {};
  const now = Date.now();
  cache.rows ??= {};
  const backingOff = (cache.dexBackoffUntil ?? 0) > now;
  let dexError = null;

  let mints = cache.discovered?.mints ?? [];
  if (!backingOff && (!cache.discovered || now - cache.discovered.at >= DISCOVERY_MS)) {
    try {
      mints = await discover();
      cache.discovered = { at: now, mints };
    } catch (error) {
      dexError = error;
    }
  }
  if ((dexError || backingOff) && (!cache.discovered || now - cache.discovered.at >= DISCOVERY_MS)) {
    try {
      mints = await jupiterTrending();
      cache.discovered = { at: now, mints, source: "jupiter" };
    } catch {
      // keep the last discovered list
    }
  }
  const wanted = [...new Set([...keepMints, ...mints])].filter((m) => m !== SOL_MINT).slice(0, 60);
  let tokens = [];
  let jupiterRows = [];
  if (wanted.length && !backingOff && !isRateLimit(dexError)) {
    try {
      tokens = tokensFromPairs(await pairsFor(wanted), Date.now());
      dexError = null;
    } catch (error) {
      dexError = error;
    }
  }
  if (isRateLimit(dexError)) cache.dexBackoffUntil = now + DEX_BACKOFF_MS;

  if (tokens.length) {
    for (const t of tokens) cache.rows[t.mint] = t;
    providers.dexscreener = "live";
  } else if (wanted.length) {
    const why = backingOff ? "rate-limited, waiting" : dexError ? dexError.message : "no data";
    // Fallback 1: Jupiter's token data (price, liquidity, 24h volume and change).
    try {
      jupiterRows = await jupiterTokens(wanted);
    } catch {
      jupiterRows = [];
    }
    const at = Date.now();
    tokens = jupiterRows.map((t) => tokenFromJupiter(t, at)).filter((t) => t.priceUsd != null && t.liquidityUsd != null);
    if (tokens.length) {
      providers.dexscreener = `live (Jupiter token data; DexScreener ${why})`;
    } else {
      // Fallback 2: fresh Jupiter prices on the last known pool data.
      const cached = wanted.map((m) => cache.rows[m]).filter((t) => t && now - t.observedAt <= CACHE_TTL_MS);
      let prices = {};
      try {
        prices = cached.length ? await jupiterPrices(cached.map((t) => t.mint)) : {};
      } catch {
        prices = {};
      }
      tokens = cached.filter((t) => prices[t.mint]).map((t) => ({ ...t, priceUsd: prices[t.mint], observedAt: Date.now(), poolDataAt: t.observedAt }));
      providers.dexscreener = tokens.length ? `live (Jupiter prices on cached pools; DexScreener ${why})` : `unavailable: ${why}`;
    }
  } else {
    providers.dexscreener = dexError ? `unavailable: ${dexError.message}` : backingOff ? "unavailable: rate-limited, waiting" : "live";
  }
  for (const [mint, row] of Object.entries(cache.rows)) if (now - row.observedAt > CACHE_TTL_MS) delete cache.rows[mint];

  let sol = { price: null, source: null };
  try {
    sol = await solPrice(!((cache.dexBackoffUntil ?? 0) > Date.now()));
    providers.sol_price = sol.price ? `live (${sol.source})` : "unavailable";
  } catch (error) {
    providers.sol_price = `unavailable: ${error.message}`;
  }
  let authorities = auditsFromJupiter(jupiterRows, now);
  const toCheck = tokens
    .filter((t) => !authorities[t.mint])
    .filter((t) => (t.liquidityUsd ?? 0) >= 10000)
    .filter((t) => !known[t.mint] || now - (known[t.mint].checkedAt ?? 0) > AUTHORITY_TTL_MS)
    .sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))
    .slice(0, maxChecks)
    .map((t) => t.mint);
  if (toCheck.length) {
    try {
      Object.assign(authorities, await audits(toCheck));
      providers.token_audit = "live (jupiter)";
    } catch (error) {
      providers.token_audit = `unavailable: ${error.message}`;
    }
  } else {
    providers.token_audit = tokens.length ? "live (jupiter)" : "unavailable: no tokens to check";
  }
  return { tokens, solPrice: sol.price, authorities, providers };
}
