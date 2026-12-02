import assert from "node:assert/strict";
import { test } from "node:test";

import { SOL_MINT, marketRegime, scoreToken, smartMoneyScore } from "./engine.js";
import { dueWallets, eventsFromTransaction, isAddress, pollWallets, smartMoney, POLL_MS } from "./wallets.js";

// Fake addresses: valid base58 shape, not real accounts.
const WALLET = "FixtureWa11et1111111111111111111111111111111";
const OTHER = "FixtureWa11et2222222222222222222222222222222";
const MINT = "FixtureMint11111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const bal = (owner, mint, amount) => ({ owner, mint, uiTokenAmount: { uiAmountString: String(amount) } });

function tx({ solPre = 2e9, solPost = 1e9, pre = [], post = [], err = null } = {}) {
  return {
    blockTime: 1_700_000_000,
    transaction: { message: { accountKeys: [{ pubkey: WALLET }, { pubkey: OTHER }] } },
    meta: { err, preBalances: [solPre, 0], postBalances: [solPost, 0], preTokenBalances: pre, postTokenBalances: post },
  };
}

test("a token increase paid with SOL is a buy", () => {
  const events = eventsFromTransaction(tx({ post: [bal(WALLET, MINT, 1000)] }), WALLET, "sig1");
  assert.equal(events.length, 1);
  assert.deepEqual({ side: events[0].side, mint: events[0].mint, amount: events[0].amount }, { side: "buy", mint: MINT, amount: 1000 });
  assert.equal(events[0].at, 1_700_000_000_000);
});

test("a token increase paid with USDC is a buy; SOL and USDC never count as tokens", () => {
  const t = tx({ solPre: 1e9, solPost: 1e9, pre: [bal(WALLET, USDC, 100)], post: [bal(WALLET, USDC, 50), bal(WALLET, MINT, 10)] });
  const events = eventsFromTransaction(t, WALLET, "sig2");
  assert.deepEqual(events.map((e) => [e.side, e.mint]), [["buy", MINT]]);
});

test("a token decrease that receives SOL is a sell", () => {
  const t = tx({ solPre: 1e9, solPost: 3e9, pre: [bal(WALLET, MINT, 500)], post: [bal(WALLET, MINT, 0)] });
  assert.deepEqual(eventsFromTransaction(t, WALLET, "s").map((e) => [e.side, e.amount]), [["sell", 500]]);
});

test("transfers in, other owners and failed transactions are not trades", () => {
  assert.equal(eventsFromTransaction(tx({ solPre: 1e9, solPost: 1e9 - 5000, post: [bal(WALLET, MINT, 10)] }), WALLET, "s").length, 0);
  assert.equal(eventsFromTransaction(tx({ post: [bal(OTHER, MINT, 10)] }), WALLET, "s").length, 0);
  assert.equal(eventsFromTransaction(tx({ post: [bal(WALLET, MINT, 10)], err: { InstructionError: [] } }), WALLET, "s").length, 0);
  assert.equal(eventsFromTransaction(null, WALLET, "s").length, 0);
});

test("smartMoney counts distinct wallets inside the window", () => {
  const now = 10 * 3600_000;
  const events = [
    { wallet: WALLET, mint: MINT, side: "buy", at: now - 1000 },
    { wallet: WALLET, mint: MINT, side: "buy", at: now - 2000 },
    { wallet: OTHER, mint: MINT, side: "buy", at: now - 3000 },
    { wallet: OTHER, mint: "Old", side: "buy", at: now - 7 * 3600_000 },
  ];
  const summary = smartMoney(events, now);
  assert.deepEqual(summary[MINT], { buyers: 2, sellers: 0, lastBuyAt: now - 1000 });
  assert.equal(summary.Old, undefined);
});

test("smart money factor: no data is null, buyers raise it, sellers lower it", () => {
  assert.equal(smartMoneyScore(undefined), null);
  assert.equal(smartMoneyScore({ buyers: 0, sellers: 0 }), null);
  assert.equal(smartMoneyScore({ buyers: 1, sellers: 0 }), 60);
  assert.equal(smartMoneyScore({ buyers: 3, sellers: 0 }), 90);
  assert.equal(smartMoneyScore({ buyers: 1, sellers: 1 }), 45);
  assert.equal(smartMoneyScore({ buyers: 0, sellers: 1 }), 40);
});

test("watched-wallet buys add a factor and raise confidence", () => {
  const regime = marketRegime([100, 101, 102, 103, 104, 105], 20);
  const token = { mint: MINT, symbol: "FIX", liquidityUsd: 200000, priceChange24h: 30, volume24h: 400000 };
  const auth = { mintAuthorityActive: false, freezeAuthorityActive: false, holderTopPct: 20 };
  const without = scoreToken(token, regime, auth);
  const withSmart = scoreToken(token, regime, auth, { buyers: 3, sellers: 0 });
  assert.equal(without.factors.find((f) => f.factor === "smart_money").used, false);
  assert.equal(withSmart.factors.find((f) => f.factor === "smart_money").score, 90);
  assert.ok(withSmart.confidence > without.confidence);
  assert.ok(withSmart.confidence >= 0.9);
});

test("addresses are validated and polling is spread over time", () => {
  assert.ok(isAddress(WALLET));
  assert.ok(!isAddress("not a wallet"));
  assert.ok(!isAddress(SOL_MINT + "0"));
  const now = 1_000_000_000;
  const tracking = { cursors: { [WALLET]: { polledAt: now - 1000 } } };
  assert.deepEqual(dueWallets(tracking, [WALLET, OTHER], now), [OTHER]);
  assert.deepEqual(dueWallets(tracking, [WALLET, OTHER], now + POLL_MS), [OTHER, WALLET]);
});

test("pollWallets without a key or wallets reports unavailable and makes no request", async () => {
  const tracking = {};
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("must not fetch");
  };
  try {
    await pollWallets("", tracking, [WALLET]);
    assert.match(tracking.status, /no Helius API key/);
    await pollWallets("key", tracking, []);
    assert.match(tracking.status, /no wallets/);
  } finally {
    globalThis.fetch = original;
  }
});

test("pollWallets records buys from Helius responses and moves the cursor", async () => {
  const now = 1_700_000_100_000;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    assert.match(String(url), /^https:\/\/mainnet\.helius-rpc\.com\/\?api-key=/);
    const result =
      body.method === "getSignaturesForAddress"
        ? [{ signature: "sigA", blockTime: 1_700_000_000, err: null }]
        : tx({ post: [bal(WALLET, MINT, 42)] });
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
  try {
    const tracking = {};
    const result = await pollWallets("key", tracking, [WALLET], now);
    assert.deepEqual(result, { polled: 1, added: 1, requests: 2 });
    assert.equal(tracking.events[0].side, "buy");
    assert.equal(tracking.cursors[WALLET].lastSignature, "sigA");
    assert.match(tracking.status, /^live/);
    // the same signature is never counted twice
    await pollWallets("key", tracking, [WALLET], now + POLL_MS);
    assert.equal(tracking.events.length, 1);
    assert.deepEqual(calls, ["getSignaturesForAddress", "getTransaction", "getSignaturesForAddress", "getTransaction"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a request budget stops polling without skipping transactions", async () => {
  const now = 1_700_000_100_000;
  const sigs = ["s3", "s2", "s1"].map((signature) => ({ signature, blockTime: 1_700_000_000, err: null }));
  const fetched = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    let result;
    if (body.method === "getSignaturesForAddress") result = body.params[1].until ? sigs.slice(0, sigs.findIndex((x) => x.signature === body.params[1].until)) : sigs;
    else {
      fetched.push(body.params[0]);
      result = tx({ post: [bal(WALLET, MINT + body.params[0], 1)] });
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  try {
    const tracking = {};
    await pollWallets("key", tracking, [WALLET], now, { maxRequests: 3 });
    assert.deepEqual(fetched, ["s1", "s2"]);
    assert.equal(tracking.cursors[WALLET].lastSignature, "s2");
    assert.equal(tracking.cursors[WALLET].polledAt, 0);
    await pollWallets("key", tracking, [WALLET], now, { maxRequests: 3 });
    assert.deepEqual(fetched, ["s1", "s2", "s3"]);
    assert.equal(tracking.events.length, 3);
    assert.equal(tracking.cursors[WALLET].polledAt, now);
  } finally {
    globalThis.fetch = original;
  }
});

test("an unreadable transaction is skipped, not retried forever", async () => {
  const now = 1_700_000_100_000;
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === "getSignaturesForAddress") {
      return { ok: true, status: 200, json: async () => ({ result: [{ signature: "good", blockTime: 1_700_000_000, err: null }, { signature: "bad", blockTime: 1_700_000_000, err: null }] }) };
    }
    assert.equal(body.params[1].maxSupportedTransactionVersion, 1);
    if (body.params[0] === "bad") return { ok: true, status: 200, json: async () => ({ error: { message: "Transaction version (2) is not supported" } }) };
    return { ok: true, status: 200, json: async () => ({ result: tx({ post: [bal(WALLET, MINT, 5)] }) }) };
  };
  try {
    const tracking = {};
    await pollWallets("key", tracking, [WALLET], now);
    assert.equal(tracking.events.length, 1);
    assert.equal(tracking.skipped, 1);
    assert.equal(tracking.cursors[WALLET].lastSignature, "good");
    assert.equal(tracking.cursors[WALLET].error, null);
  } finally {
    globalThis.fetch = original;
  }
});

test("a raw Helius webhook delivery records watched-wallet buys once", async () => {
  const { ingestWebhook, webhookHealthy } = await import("./wallets.js");
  const now = 1_700_000_100_000;
  const raw = tx({ post: [bal(WALLET, MINT, 77)] });
  raw.transaction.message.accountKeys = [WALLET, OTHER]; // raw payloads list keys as strings
  raw.transaction.signatures = ["hookSig"];
  const tracking = { webhook: { active: true } };
  assert.equal(webhookHealthy(tracking, now), false);
  const first = ingestWebhook(tracking, [raw], [WALLET], now);
  assert.deepEqual(first, { added: 1, buys: 1, transactions: 1 });
  assert.equal(tracking.events[0].via, "webhook");
  assert.equal(tracking.events[0].side, "buy");
  assert.ok(webhookHealthy(tracking, now + 60_000));
  // a repeated delivery and an unwatched wallet add nothing
  assert.equal(ingestWebhook(tracking, [raw], [WALLET], now).added, 0);
  assert.equal(ingestWebhook({}, [raw], [OTHER], now).added, 0);
  assert.deepEqual(tracking.hookSignatures, ["hookSig"]);
});

test("polling skips transactions the webhook already delivered and slows down", async () => {
  const { ingestWebhook, BACKUP_POLL_MS } = await import("./wallets.js");
  const now = 1_700_000_100_000;
  const tracking = { cursors: { [WALLET]: { lastSignature: "old", polledAt: now - POLL_MS } } };
  const raw = tx({ post: [bal(WALLET, MINT, 1)] });
  raw.transaction.signatures = ["hookSig"];
  ingestWebhook(tracking, [raw], [WALLET], now);
  assert.deepEqual(dueWallets(tracking, [WALLET], now, 8, BACKUP_POLL_MS), []);
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    const result = body.method === "getSignaturesForAddress" ? [{ signature: "hookSig", blockTime: 1_700_000_000, err: null }] : null;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  try {
    await pollWallets("key", tracking, [WALLET], now);
    assert.deepEqual(calls, ["getSignaturesForAddress"]);
    assert.equal(tracking.events.length, 1);
    assert.equal(tracking.cursors[WALLET].lastSignature, "hookSig");
  } finally {
    globalThis.fetch = original;
  }
});
