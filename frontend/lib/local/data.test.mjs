import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchMarket } from "./data.js";

const MINT = "FixtureMint11111111111111111111111111111111";
const pair = (price) => ({
  chainId: "solana",
  baseToken: { address: MINT, symbol: "FIX", name: "Fixture" },
  priceUsd: String(price),
  liquidity: { usd: 80000 },
  volume: { h24: 120000 },
  priceChange: { h24: 12 },
});

function fakeFetch(routes, calls) {
  return async (url) => {
    const u = String(url);
    calls.push(u);
    for (const [prefix, handler] of routes) {
      if (u.startsWith(prefix)) {
        const result = handler(u);
        if (result === 429) return { ok: false, status: 429, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => result };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test("discovery is cached for 5 minutes and pairs are fetched every pass", async () => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch(
    [
      ["https://api.dexscreener.com/token-profiles", () => [{ chainId: "solana", tokenAddress: MINT }]],
      ["https://api.dexscreener.com/token-boosts", () => []],
      ["https://api.dexscreener.com/tokens/v1/solana/", () => [pair(1)]],
      ["https://api.jup.ag/price/v3", () => ({})],
      ["https://api.jup.ag/tokens/v2/search", () => []],
    ],
    calls,
  );
  try {
    const cache = {};
    await fetchMarket([], {}, 20, cache);
    const second = await fetchMarket([], {}, 20, cache);
    assert.equal(calls.filter((u) => u.includes("token-profiles")).length, 1);
    assert.equal(calls.filter((u) => u.includes("/tokens/v1/solana/")).length >= 2, true);
    assert.equal(second.tokens[0].mint, MINT);
    assert.equal(second.providers.dexscreener, "live");
  } finally {
    globalThis.fetch = original;
  }
});

test("a DexScreener 429 backs off and prices come from Jupiter on cached pool data", async () => {
  const calls = [];
  let limited = false;
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch(
    [
      ["https://api.dexscreener.com/token-profiles", () => (limited ? 429 : [{ chainId: "solana", tokenAddress: MINT }])],
      ["https://api.dexscreener.com/token-boosts", () => (limited ? 429 : [])],
      ["https://api.dexscreener.com/tokens/v1/solana/", () => (limited ? 429 : [pair(1)])],
      ["https://api.jup.ag/price/v3", (u) => (u.includes(MINT) ? { [MINT]: { usdPrice: 1.5 } } : {})],
      ["https://api.jup.ag/tokens/v2/search", () => []],
    ],
    calls,
  );
  try {
    const cache = {};
    await fetchMarket([], {}, 20, cache);
    limited = true;
    const market = await fetchMarket([MINT], {}, 20, cache);
    assert.equal(market.tokens.length, 1);
    assert.equal(market.tokens[0].priceUsd, 1.5);
    assert.equal(market.tokens[0].liquidityUsd, 80000);
    assert.match(market.providers.dexscreener, /^live \(Jupiter prices on cached pools; DexScreener HTTP 429\)/);
    assert.ok(cache.dexBackoffUntil > Date.now());
    // while backing off, DexScreener is not called at all
    const before = calls.filter((u) => u.includes("dexscreener")).length;
    const again = await fetchMarket([MINT], {}, 20, cache);
    assert.equal(calls.filter((u) => u.includes("dexscreener")).length, before);
    assert.match(again.providers.dexscreener, /rate-limited, waiting/);
  } finally {
    globalThis.fetch = original;
  }
});

test("without cached pool data a rate-limited token is skipped, not invented", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch(
    [
      ["https://api.dexscreener.com/", () => 429],
      ["https://api.jup.ag/price/v3", () => ({ [MINT]: { usdPrice: 2 } })],
    ],
    [],
  );
  try {
    const market = await fetchMarket([MINT], {}, 20, {});
    assert.equal(market.tokens.length, 0);
    assert.match(market.providers.dexscreener, /^unavailable: HTTP 429/);
  } finally {
    globalThis.fetch = original;
  }
});

test("when DexScreener rate-limits, Jupiter token data and trending list take over", async () => {
  const OTHER = "FixtureOther1111111111111111111111111111111";
  const row = (id, price) => ({
    id,
    symbol: id.slice(7, 10),
    usdPrice: price,
    liquidity: 90000,
    mcap: 1e6,
    stats24h: { priceChange: 25, buyVolume: 60000, sellVolume: 40000 },
    audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: 18 },
  });
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch(
    [
      ["https://api.dexscreener.com/", () => 429],
      ["https://api.jup.ag/tokens/v2/toptrending", () => [row(OTHER, 2), { id: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", tags: [] }, { id: "FixtureStock111111111111111111111111111111", tags: ["xstocks"] }]],
      ["https://api.jup.ag/tokens/v2/search", (u) => [row(MINT, 1.2), row(OTHER, 2)].filter((r) => u.includes(r.id))],
      ["https://api.jup.ag/price/v3", () => ({})],
    ],
    [],
  );
  try {
    const cache = {};
    const market = await fetchMarket([MINT], {}, 20, cache);
    assert.deepEqual(cache.discovered.mints, [OTHER]);
    assert.deepEqual(market.tokens.map((t) => t.mint).sort(), [MINT, OTHER].sort());
    const fix = market.tokens.find((t) => t.mint === MINT);
    assert.deepEqual(
      { price: fix.priceUsd, liquidity: fix.liquidityUsd, volume: fix.volume24h, change: fix.priceChange24h },
      { price: 1.2, liquidity: 90000, volume: 100000, change: 25 },
    );
    assert.match(market.providers.dexscreener, /^live \(Jupiter token data; DexScreener HTTP 429\)/);
    assert.equal(market.authorities[MINT].mintAuthorityActive, false);
    assert.equal(market.authorities[MINT].holderTopPct, 0.18);
  } finally {
    globalThis.fetch = original;
  }
});
