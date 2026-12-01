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

async function solPrice() {
  try {
    const body = await getJson(`${JUP_PRICE}?ids=${SOL_MINT}`);
    const price = num(body?.[SOL_MINT]?.usdPrice);
    if (price) return { price, source: "jupiter" };
  } catch {
    // fall back to DexScreener below
  }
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

/**
 * One market snapshot. `keepMints` are open positions that must stay priced.
 * `known` is the cached authority map; up to `maxChecks` liquid tokens without
 * a recent check are looked up in Jupiter's token audit.
 */
export async function fetchMarket(keepMints, known, maxChecks = 20) {
  const providers = {};
  let mints = [];
  try {
    mints = await discover();
    providers.dexscreener = "live";
  } catch (error) {
    providers.dexscreener = `unavailable: ${error.message}`;
  }
  const wanted = [...new Set([...keepMints, ...mints])].filter((m) => m !== SOL_MINT).slice(0, 60);
  let tokens = [];
  if (wanted.length) {
    try {
      tokens = tokensFromPairs(await pairsFor(wanted), Date.now());
      providers.dexscreener = "live";
    } catch (error) {
      providers.dexscreener = `unavailable: ${error.message}`;
    }
  }
  let sol = { price: null, source: null };
  try {
    sol = await solPrice();
    providers.sol_price = sol.price ? `live (${sol.source})` : "unavailable";
  } catch (error) {
    providers.sol_price = `unavailable: ${error.message}`;
  }
  let authorities = {};
  const now = Date.now();
  const toCheck = tokens
    .filter((t) => (t.liquidityUsd ?? 0) >= 10000)
    .filter((t) => !known[t.mint] || now - (known[t.mint].checkedAt ?? 0) > AUTHORITY_TTL_MS)
    .sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))
    .slice(0, maxChecks)
    .map((t) => t.mint);
  if (toCheck.length) {
    try {
      authorities = await audits(toCheck);
      providers.token_audit = "live (jupiter)";
    } catch (error) {
      providers.token_audit = `unavailable: ${error.message}`;
    }
  }
  return { tokens, solPrice: sol.price, authorities, providers };
}
