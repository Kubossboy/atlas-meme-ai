// Token facts for the position detail, like a DexScreener token page: holders,
// top holders, trading activity by window, supply and market cap, audit flags,
// and links. Sources: Jupiter tokens v2 and DexScreener (no key), plus the
// largest holders through the owner's Helius key when one is set. Read only;
// a source that fails is reported as unavailable and its fields stay null.

const JUP = "https://api.jup.ag/tokens/v2/search?query=";
const DEX = "https://api.dexscreener.com/tokens/v1/solana/";
const HELIUS = "https://mainnet.helius-rpc.com/?api-key=";
const TTL_MS = 60_000;
/** Top holders cost 3 Helius credits; they change slowly, so they are kept 10 minutes. */
const HOLDERS_TTL_MS = 10 * 60_000;
const TOP_HOLDERS = 10;

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

async function getJson(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function window(stats) {
  if (!stats) return null;
  return {
    price_change_pct: num(stats.priceChange),
    buy_volume_usd: num(stats.buyVolume),
    sell_volume_usd: num(stats.sellVolume),
    buys: num(stats.numBuys),
    sells: num(stats.numSells),
    traders: num(stats.numTraders),
    net_buyers: num(stats.numNetBuyers),
    holder_change_pct: num(stats.holderChange),
    liquidity_change_pct: num(stats.liquidityChange),
  };
}

/** Jupiter tokens v2 row as token facts. */
export function factsFromJupiter(t) {
  if (!t) return null;
  const audit = t.audit ?? {};
  return {
    name: t.name ?? null,
    symbol: t.symbol ?? null,
    icon: typeof t.icon === "string" && t.icon.startsWith("https://") ? t.icon : null,
    holders: num(t.holderCount),
    organic_score: num(t.organicScore),
    organic_label: t.organicScoreLabel ?? null,
    top_holders_pct: num(audit.topHoldersPercentage),
    dev_balance_pct: num(audit.devBalancePercentage),
    mint_authority_disabled: audit.mintAuthorityDisabled ?? null,
    freeze_authority_disabled: audit.freezeAuthorityDisabled ?? null,
    price_usd: num(t.usdPrice),
    market_cap: num(t.mcap),
    fdv: num(t.fdv),
    liquidity_usd: num(t.liquidity),
    circulating_supply: num(t.circSupply),
    total_supply: num(t.totalSupply),
    launchpad: t.launchpad ?? null,
    created_at: t.firstPool?.createdAt ?? t.createdAt ?? null,
    website: typeof t.website === "string" ? t.website : null,
    twitter: typeof t.twitter === "string" ? t.twitter : null,
    telegram: typeof t.telegram === "string" ? t.telegram : null,
    windows: { "5m": window(t.stats5m), "1h": window(t.stats1h), "6h": window(t.stats6h), "24h": window(t.stats24h) },
  };
}

/** Deepest DexScreener pair as pool facts. */
export function factsFromDex(pairs) {
  const best = (Array.isArray(pairs) ? pairs : [])
    .filter((p) => p?.chainId === "solana")
    .sort((a, b) => (num(b.liquidity?.usd) ?? 0) - (num(a.liquidity?.usd) ?? 0))[0];
  if (!best) return null;
  const tx = (w) => ({ buys: num(best.txns?.[w]?.buys), sells: num(best.txns?.[w]?.sells), volume_usd: num(best.volume?.[w]), price_change_pct: num(best.priceChange?.[w]) });
  const safeUrl = (u) => (typeof u === "string" && /^https:\/\//.test(u) ? u : null);
  return {
    dex: best.dexId ?? null,
    pair_address: best.pairAddress ?? null,
    pair_url: safeUrl(best.url),
    quote_symbol: best.quoteToken?.symbol ?? null,
    pair_created_at: num(best.pairCreatedAt),
    liquidity_usd: num(best.liquidity?.usd),
    market_cap: num(best.marketCap),
    fdv: num(best.fdv),
    windows: { "5m": tx("m5"), "1h": tx("h1"), "6h": tx("h6"), "24h": tx("h24") },
    image: safeUrl(best.info?.imageUrl),
    websites: (best.info?.websites ?? []).map((w) => ({ label: w.label ?? "Website", url: safeUrl(w.url) })).filter((w) => w.url),
    socials: (best.info?.socials ?? []).map((x) => ({ type: x.type ?? "link", url: safeUrl(x.url) })).filter((x) => x.url),
    boosts: num(best.boosts?.active),
  };
}

async function rpc(key, method, params) {
  const body = await getJson(HELIUS + encodeURIComponent(key), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (body.error) throw new Error(body.error.message ?? "RPC error");
  return body.result;
}

/** Largest holders (owner wallets) with their share of supply, through Helius. */
export async function topHolders(key, mint, pairAddress) {
  const [largest, supply] = await Promise.all([rpc(key, "getTokenLargestAccounts", [mint]), rpc(key, "getTokenSupply", [mint])]);
  const accounts = (largest?.value ?? []).slice(0, TOP_HOLDERS);
  const total = num(supply?.value?.uiAmountString ?? supply?.value?.uiAmount);
  const owners = accounts.length
    ? ((await rpc(key, "getMultipleAccounts", [accounts.map((a) => a.address), { encoding: "jsonParsed" }]))?.value ?? [])
    : [];
  return accounts.map((a, i) => {
    const owner = owners[i]?.data?.parsed?.info?.owner ?? null;
    const amount = num(a.uiAmountString ?? a.uiAmount);
    return {
      owner,
      token_account: a.address,
      amount,
      pct: total && amount != null ? amount / total : null,
      is_pool: Boolean(pairAddress && owner === pairAddress),
    };
  });
}

/**
 * Everything known about one token; `cache` keeps answers for a minute.
 * `spendHelius(credits)` returns false when the Helius allowance is used up.
 */
export async function fetchTokenInfo(mint, { heliusKey = "", cache = {}, spendHelius = null } = {}) {
  const now = Date.now();
  const hit = cache[mint];
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const [jup, dex] = await Promise.allSettled([getJson(JUP + mint), getJson(DEX + mint)]);
  const jupiter = jup.status === "fulfilled" ? factsFromJupiter((jup.value ?? []).find((t) => t?.id === mint)) : null;
  const pool = dex.status === "fulfilled" ? factsFromDex(dex.value) : null;
  let holders = null;
  let holdersStatus = heliusKey ? "live (helius)" : "unavailable: add a Helius API key in Settings";
  const held = (cache.holders ??= {})[mint];
  if (held && now - held.at < HOLDERS_TTL_MS) {
    holders = held.value;
  } else if (heliusKey && spendHelius && !spendHelius(3)) {
    holdersStatus = "paused: today's Helius credit allowance is used up (free plan)";
  } else if (heliusKey) {
    try {
      holders = await topHolders(heliusKey, mint, pool?.pair_address ?? null);
      cache.holders[mint] = { at: now, value: holders };
    } catch (error) {
      holdersStatus = `unavailable: ${(error instanceof Error ? error.message : "Helius failed").replace(/api-key=[^&\s"]+/g, "api-key=***")}`;
    }
  }
  const value = {
    mint,
    fetched_at: new Date(now).toISOString(),
    jupiter,
    pool,
    top_holders: holders,
    sources: {
      jupiter: jup.status === "fulfilled" ? (jupiter ? "live" : "unavailable: token not listed") : `unavailable: ${jup.reason?.message ?? "failed"}`,
      dexscreener: dex.status === "fulfilled" ? (pool ? "live" : "unavailable: no Solana pair") : `unavailable: ${dex.reason?.message ?? "failed"}`,
      helius: holdersStatus,
    },
  };
  for (const [k, v] of Object.entries(cache)) if (k !== "holders" && now - v.at > TTL_MS) delete cache[k];
  for (const [k, v] of Object.entries(cache.holders)) if (now - v.at > HOLDERS_TTL_MS) delete cache.holders[k];
  cache[mint] = { at: now, value };
  return value;
}
