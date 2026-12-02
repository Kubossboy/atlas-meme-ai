// Smart-wallet tracking for browser mode, through Helius RPC.
//
// The owner pastes a Helius API key in Settings. It stays in this browser's
// localStorage (never in the account backup, never in the repository) and is
// sent only to mainnet.helius-rpc.com. Wallets are public addresses the owner
// adds by hand. For each wallet we read recent signatures and parsed
// transactions and record token balance changes of that wallet as buys or
// sells. Nothing here signs or sends a transaction.

import { SOL_MINT } from "./engine.js";

export const HELIUS_KEY_STORAGE = "atlas-helius-key";
const RPC_HOST = "https://mainnet.helius-rpc.com/?api-key=";

// Quote assets: moving these is paying or receiving, not buying a token.
export const QUOTE_MINTS = new Set([
  SOL_MINT,
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

export const POLL_MS = 3 * 60_000; // per wallet; keeps a 25-wallet list well inside the free plan
/** With a working Helius webhook, polling is only a backstop for missed deliveries. */
export const BACKUP_POLL_MS = 15 * 60_000;
/** A webhook counts as working while a delivery arrived within this long. */
export const WEBHOOK_HEALTHY_MS = 2 * 3600_000;
const MAX_HOOK_SIGNATURES = 1000;
export const SIGNATURES_PER_POLL = 10;
export const BOOTSTRAP_WINDOW_MS = 24 * 3600_000;
export const SMART_WINDOW_MS = 6 * 3600_000;
export const MAX_WALLETS = 25;
/** Highest transaction version we can parse (legacy, v0, v1). */
const MAX_TX_VERSION = 1;
const MAX_EVENTS = 500;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isAddress = (value) => typeof value === "string" && ADDRESS.test(value);

export function readKey() {
  try {
    return window.localStorage.getItem(HELIUS_KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

export function writeKey(key) {
  try {
    if (key) window.localStorage.setItem(HELIUS_KEY_STORAGE, key);
    else window.localStorage.removeItem(HELIUS_KEY_STORAGE);
    return true;
  } catch {
    return false;
  }
}

async function rpc(key, method, params) {
  const response = await fetch(RPC_HOST + encodeURIComponent(key), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (response.status === 401 || response.status === 403) throw new Error("Helius rejected the API key");
  if (response.status === 429) throw new Error("Helius rate limit reached");
  if (!response.ok) throw new Error(`Helius HTTP ${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error(`Helius: ${body.error.message ?? "RPC error"}`);
  return body.result;
}

/** Checks the key with one cheap call. Returns the current slot. */
export async function testKey(key) {
  if (!key) throw new Error("no API key");
  const slot = await rpc(key, "getSlot", [{ commitment: "confirmed" }]);
  if (typeof slot !== "number") throw new Error("unexpected Helius response");
  return slot;
}

/**
 * Token balance changes owned by `wallet` in one jsonParsed transaction.
 * Returns [{ mint, delta }] for non-quote mints with a non-zero change.
 */
export function walletTokenDeltas(tx, wallet) {
  const meta = tx?.meta;
  if (!meta || meta.err) return [];
  const sum = (rows) => {
    const out = new Map();
    for (const row of rows ?? []) {
      if (row?.owner !== wallet || !row.mint) continue;
      const amount = Number(row.uiTokenAmount?.uiAmountString ?? row.uiTokenAmount?.uiAmount ?? 0);
      out.set(row.mint, (out.get(row.mint) ?? 0) + (Number.isFinite(amount) ? amount : 0));
    }
    return out;
  };
  const pre = sum(meta.preTokenBalances);
  const post = sum(meta.postTokenBalances);
  const deltas = [];
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    if (QUOTE_MINTS.has(mint)) continue;
    const delta = (post.get(mint) ?? 0) - (pre.get(mint) ?? 0);
    if (Math.abs(delta) > 1e-9) deltas.push({ mint, delta });
  }
  return deltas;
}

/**
 * Buy or sell events from one transaction. A token increase counts as a buy
 * only when the wallet also paid SOL, USDC or USDT in the same transaction;
 * a plain transfer in or an airdrop is not a buy.
 */
export function eventsFromTransaction(tx, wallet, signature) {
  const deltas = walletTokenDeltas(tx, wallet);
  if (!deltas.length) return [];
  const keys = tx.transaction?.message?.accountKeys ?? [];
  const index = keys.findIndex((k) => (typeof k === "string" ? k : k?.pubkey) === wallet);
  const solDelta = index >= 0 ? ((tx.meta.postBalances?.[index] ?? 0) - (tx.meta.preBalances?.[index] ?? 0)) / 1e9 : 0;
  let quoteDelta = 0;
  for (const side of ["pre", "post"]) {
    for (const row of tx.meta[`${side}TokenBalances`] ?? []) {
      if (row?.owner !== wallet || !QUOTE_MINTS.has(row.mint)) continue;
      const amount = Number(row.uiTokenAmount?.uiAmountString ?? 0);
      quoteDelta += side === "post" ? amount : -amount;
    }
  }
  const paid = solDelta < -0.001 || quoteDelta < -0.01;
  const received = solDelta > 0.001 || quoteDelta > 0.01;
  const at = typeof tx.blockTime === "number" ? tx.blockTime * 1000 : null;
  const events = [];
  for (const { mint, delta } of deltas) {
    if (delta > 0 && paid) events.push({ wallet, mint, side: "buy", amount: delta, signature, at });
    else if (delta < 0 && received) events.push({ wallet, mint, side: "sell", amount: -delta, signature, at });
  }
  return events;
}

/** Wallets due for a poll, oldest first, at most `limit`. */
export function dueWallets(tracking, wallets, now, limit = 8, pollMs = POLL_MS) {
  return wallets
    .map((address) => ({ address, polledAt: tracking.cursors?.[address]?.polledAt ?? 0 }))
    .filter((w) => now - w.polledAt >= pollMs)
    .sort((a, b) => a.polledAt - b.polledAt)
    .slice(0, limit)
    .map((w) => w.address);
}

/**
 * Polls due wallets and appends new events to `tracking` (mutated):
 * { cursors: {address: {lastSignature, polledAt, error}}, events: [], status }
 */
export async function pollWallets(key, tracking, wallets, now = Date.now(), options = {}) {
  tracking.cursors ??= {};
  tracking.events ??= [];
  if (!key) {
    tracking.status = `unavailable: ${options.missingKeyDetail ?? "no Helius API key in Settings"}`;
    return { polled: 0, added: 0, requests: 0 };
  }
  if (!wallets.length) {
    tracking.status = "unavailable: no wallets in the watchlist";
    return { polled: 0, added: 0, requests: 0 };
  }
  let budget = options.maxRequests ?? Infinity;
  if (budget < 2) {
    tracking.status = "paused: today's Helius credit allowance is used up (free plan); polling resumes at 00:00 UTC";
    return { polled: 0, added: 0, requests: 0 };
  }
  let requests = 0;
  const seen = new Set(tracking.events.map((e) => `${e.signature}:${e.mint}`));
  // Transactions the webhook already delivered are not fetched again.
  const delivered = new Set(tracking.hookSignatures ?? []);
  let added = 0;
  let polled = 0;
  let failure = null;
  for (const wallet of dueWallets(tracking, wallets, now, 8, options.pollMs ?? POLL_MS)) {
    if (budget < 2) break;
    const cursor = tracking.cursors[wallet] ?? {};
    let lastDone = cursor.lastSignature ?? null;
    try {
      const params = { limit: SIGNATURES_PER_POLL, commitment: "confirmed" };
      if (cursor.lastSignature) params.until = cursor.lastSignature;
      budget -= 1;
      requests += 1;
      const signatures = (await rpc(key, "getSignaturesForAddress", [wallet, params])) ?? [];
      // Oldest first, so running out of budget never skips a transaction.
      const ordered = [...signatures].reverse();
      let complete = true;
      for (const sig of ordered) {
        const wanted = !sig.err && !delivered.has(sig.signature) && (cursor.lastSignature || (sig.blockTime ?? 0) * 1000 >= now - BOOTSTRAP_WINDOW_MS);
        if (wanted) {
          if (budget < 1) {
            complete = false;
            break;
          }
          budget -= 1;
          requests += 1;
          let tx = null;
          try {
            tx = await rpc(key, "getTransaction", [
              sig.signature,
              { encoding: "jsonParsed", maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: "confirmed" },
            ]);
          } catch (error) {
            // A key or rate-limit problem stops the poll; one unreadable transaction is skipped.
            if (/key|rate limit/.test(error instanceof Error ? error.message : "")) throw error;
            tracking.skipped = (tracking.skipped ?? 0) + 1;
          }
          for (const event of eventsFromTransaction(tx, wallet, sig.signature)) {
            const id = `${event.signature}:${event.mint}`;
            if (seen.has(id)) continue;
            seen.add(id);
            tracking.events.push({ ...event, at: event.at ?? (sig.blockTime ? sig.blockTime * 1000 : now) });
            added += 1;
          }
        }
        lastDone = sig.signature;
      }
      // An unfinished wallet keeps its old poll time so it comes back first.
      tracking.cursors[wallet] = { lastSignature: lastDone, polledAt: complete ? now : cursor.polledAt ?? 0, error: null };
      polled += 1;
    } catch (error) {
      failure = error instanceof Error ? error.message : "Helius request failed";
      tracking.cursors[wallet] = { ...cursor, lastSignature: lastDone, polledAt: now, error: failure };
      if (/key|rate limit/.test(failure)) break;
    }
  }
  tracking.events.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  if (tracking.events.length > MAX_EVENTS) tracking.events.length = MAX_EVENTS;
  tracking.status = failure ? `unavailable: ${failure}` : `live (${wallets.length} wallets)`;
  tracking.checkedAt = now;
  return { polled, added, requests };
}

/** True while Helius webhook deliveries arrive (polling then slows to a backstop). */
export function webhookHealthy(tracking, now = Date.now()) {
  const hook = tracking?.webhook;
  return Boolean(hook?.active && hook.lastDeliveryAt && now - hook.lastDeliveryAt < WEBHOOK_HEALTHY_MS);
}

function signatureOf(tx) {
  return tx?.signature ?? tx?.transaction?.signatures?.[0] ?? null;
}

/**
 * Records one Helius "raw" webhook delivery: an array of transactions in the
 * getTransaction shape. Each watched wallet that appears in a transaction is
 * read with the same rules as polling. Returns { added, buys, transactions }.
 */
export function ingestWebhook(tracking, payload, wallets, now = Date.now()) {
  tracking.events ??= [];
  const txs = (Array.isArray(payload) ? payload : [payload]).filter((tx) => tx && typeof tx === "object");
  const watched = new Set(wallets);
  const seen = new Set(tracking.events.map((e) => `${e.signature}:${e.mint}`));
  const signatures = new Set(tracking.hookSignatures ?? []);
  let added = 0;
  let buys = 0;
  for (const tx of txs) {
    const signature = signatureOf(tx);
    if (!signature) continue;
    signatures.add(signature);
    const involved = new Set();
    for (const key of tx.transaction?.message?.accountKeys ?? []) {
      const address = typeof key === "string" ? key : key?.pubkey;
      if (watched.has(address)) involved.add(address);
    }
    for (const row of [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])]) {
      if (watched.has(row?.owner)) involved.add(row.owner);
    }
    for (const wallet of involved) {
      for (const event of eventsFromTransaction(tx, wallet, signature)) {
        const id = `${event.signature}:${event.mint}`;
        if (seen.has(id)) continue;
        seen.add(id);
        tracking.events.push({ ...event, at: event.at ?? now, via: "webhook" });
        added += 1;
        if (event.side === "buy") buys += 1;
      }
    }
  }
  tracking.hookSignatures = [...signatures].slice(-MAX_HOOK_SIGNATURES);
  tracking.events.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  if (tracking.events.length > MAX_EVENTS) tracking.events.length = MAX_EVENTS;
  const hook = (tracking.webhook ??= {});
  hook.lastDeliveryAt = now;
  hook.deliveries = (hook.deliveries ?? 0) + 1;
  hook.transactions = (hook.transactions ?? 0) + txs.length;
  hook.events = (hook.events ?? 0) + added;
  return { added, buys, transactions: txs.length };
}

/**
 * Per-mint smart-money summary over the last `windowMs`:
 * { mint: { buyers, sellers, lastBuyAt } } counting distinct wallets.
 */
export function smartMoney(events, now, windowMs = SMART_WINDOW_MS) {
  const out = {};
  for (const e of events ?? []) {
    if (!e.at || now - e.at > windowMs) continue;
    const row = (out[e.mint] ??= { buyers: new Set(), sellers: new Set(), lastBuyAt: null });
    if (e.side === "buy") {
      row.buyers.add(e.wallet);
      row.lastBuyAt = Math.max(row.lastBuyAt ?? 0, e.at);
    } else row.sellers.add(e.wallet);
  }
  return Object.fromEntries(
    Object.entries(out).map(([mint, r]) => [mint, { buyers: r.buyers.size, sellers: r.sellers.size, lastBuyAt: r.lastBuyAt }]),
  );
}
