import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULTS,
  SOL_MINT,
  activityScore,
  assessToken,
  closePosition,
  marketRegime,
  newState,
  portfolio,
  replayCash,
  runCycle,
  scoreToken,
  simulateBuy,
  simulateSell,
  sizeEntry,
  validateConfig,
} from "./engine.js";

const MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const T0 = Date.UTC(2026, 11, 1, 12);

function token(over = {}) {
  return {
    mint: MINT,
    symbol: "TEST",
    priceUsd: 0.01,
    liquidityUsd: 200000,
    volume24h: 600000,
    priceChange24h: 45,
    observedAt: T0,
    ...over,
  };
}

// Three liquid fillers so the regime is tradeable.
const fillers = (at) =>
  ["A", "B", "C"].map((s, i) => ({
    mint: `${s}${"1".repeat(43)}`,
    symbol: s,
    priceUsd: 1,
    liquidityUsd: 50000 + i,
    volume24h: 0,
    priceChange24h: -20,
    observedAt: at,
  }));

const safe = { [MINT]: { mintAuthorityActive: false, freezeAuthorityActive: false } };

function market(at, over = {}) {
  return { tokens: [token({ observedAt: at, ...over }), ...fillers(at)], solPrice: 150, authorities: safe };
}

function reconcile(state) {
  const book = portfolio(state);
  close(state.cash, replayCash(state));
  close(book.equity, state.startingCapital + book.realized + book.unrealized);
  assert.ok(state.cash >= 0);
  for (const p of state.positions) {
    const trades = state.trades.filter((t) => t.positionId === p.id);
    const bought = trades.filter((t) => t.side === "buy").reduce((a, t) => a + t.quantity, 0);
    const sold = trades.filter((t) => t.side === "sell").reduce((a, t) => a + t.quantity, 0);
    close(p.quantity, bought - sold, 1e-6);
  }
}

test("safety and regime follow the backend rules", () => {
  assert.equal(assessToken({ mintAuthorityActive: false, freezeAuthorityActive: false, liquidityUsd: 50000 }).safety, 70);
  assert.equal(assessToken({ liquidityUsd: 50000 }).safety, 54); // unknown authorities
  assert.equal(assessToken({ mintAuthorityActive: true, freezeAuthorityActive: true, liquidityUsd: 50000 }).safety, 15);
  assert.equal(assessToken({ mintAuthorityActive: false, freezeAuthorityActive: false, liquidityUsd: 50000, holderTopPct: 0.3 }).safety, 70);
  assert.equal(assessToken({ mintAuthorityActive: false, freezeAuthorityActive: false, liquidityUsd: 50000, holderTopPct: 0.9 }).safety, 55);
  assert.equal(marketRegime([100], 5).recommendation, "NO TRADE");
  assert.equal(marketRegime([100, 101], 2).regime, "low-liquidity");
  assert.equal(marketRegime([100, 90], 5).regime, "weak market");
  assert.equal(marketRegime([100, 101], 3).recommendation, "TRADEABLE");
  assert.equal(activityScore(0, 1000), 30);
  assert.equal(activityScore(null, 1000), null);
});

test("BUY needs score 70, safety 55, three factors, and a tradeable market", () => {
  const regime = marketRegime([150, 150], 4);
  const buy = scoreToken(token(), regime, safe[MINT]);
  assert.equal(buy.action, "BUY");
  assert.equal(scoreToken(token(), regime, {}).action, "WAIT"); // authorities unknown: safety 54
  assert.equal(scoreToken(token({ priceChange24h: 120 }), regime, safe[MINT]).action, "WAIT"); // anti-FOMO
  assert.equal(scoreToken(token(), marketRegime([150], 4), safe[MINT]).action, "WAIT");
  assert.equal(scoreToken(token({ priceChange24h: 5 }), regime, safe[MINT]).action, "WAIT");
});

test("simulator charges impact, slippage, and fees and fills partially in thin pools", () => {
  const c = { ...DEFAULTS };
  const fill = simulateBuy(50, { priceUsd: 2, liquidityUsd: 100000, ageSeconds: 5 }, c);
  close(fill.price, 2 * 1.001 * 1.0065, 1e-12);
  close(fill.fee, 50 * 0.0025 + 0.022);
  assert.equal(fill.status, "filled");
  assert.equal(simulateBuy(200, { priceUsd: 1, liquidityUsd: 10000, ageSeconds: 5 }, c).status, "partial");
  assert.match(simulateBuy(50, { priceUsd: 1, liquidityUsd: 100000, ageSeconds: 999 }, c).reason, /stale/);
  const sell = simulateSell(100, { priceUsd: 1, liquidityUsd: 100000, ageSeconds: 5 }, c);
  assert.ok(sell.price < 1 && sell.fee > 0);
});

test("a cycle opens one position, stops out, and the book reconciles", () => {
  const state = newState();
  state.status = "running";
  runCycle(state, { ...market(T0), solPrice: 150 }, T0);
  const first = runCycle(state, market(T0 + 60e3), T0 + 60e3);
  assert.equal(first.entries.find((e) => e.mint === MINT).action, "opened");
  const again = runCycle(state, market(T0 + 120e3), T0 + 120e3);
  assert.equal(again.entries.length, 0, "the pause between buys holds further entries");
  assert.equal(state.positions.filter((p) => p.status === "open").length, 1);
  const p = state.positions[0];
  close(p.costBasis, (500 * 0.01) / 0.15 + p.fees, 1e-6);
  reconcile(state);

  const drop = runCycle(state, market(T0 + 180e3, { priceUsd: 0.008 }), T0 + 180e3);
  assert.equal(drop.exits[0].action, "stop_loss");
  assert.equal(p.status, "closed");
  assert.ok(p.realized < -5 && p.realized > -10);
  reconcile(state);
});

test("partial take profit moves the stop to entry, then the trailing stop closes", () => {
  const state = newState();
  state.status = "running";
  runCycle(state, market(T0), T0);
  runCycle(state, market(T0 + 60e3), T0 + 60e3);
  const p = state.positions[0];
  const initial = p.quantity;
  runCycle(state, market(T0 + 120e3, { priceUsd: 0.0135, priceChange24h: 150 }), T0 + 120e3);
  assert.ok(p.partialTaken);
  close(p.quantity, initial / 2, 1e-6);
  close(p.stopPrice, p.entryPrice, 1e-12);
  runCycle(state, market(T0 + 180e3, { priceUsd: 0.016, priceChange24h: 150 }), T0 + 180e3);
  const out = runCycle(state, market(T0 + 240e3, { priceUsd: 0.0125, priceChange24h: 150 }), T0 + 240e3);
  assert.equal(out.exits[0].action, "trailing_stop");
  assert.equal(p.status, "closed");
  assert.ok(p.realized > 0);
  reconcile(state);
});

test("stale data defers exits; paused bots open nothing; manual close works", () => {
  const state = newState();
  state.status = "running";
  runCycle(state, market(T0), T0);
  runCycle(state, market(T0 + 60e3), T0 + 60e3);
  const stale = runCycle(state, market(T0, {}), T0 + 3600e3);
  assert.equal(stale.exits[0].action, "deferred");
  assert.equal(state.positions[0].status, "open");

  const paused = newState();
  paused.status = "paused";
  runCycle(paused, market(T0), T0);
  assert.equal(runCycle(paused, market(T0 + 60e3), T0 + 60e3).entries.length, 0);

  const done = closePosition(state, state.positions[0].id, { priceUsd: 0.01, liquidityUsd: 200000, ageSeconds: 1 }, T0 + 3601e3);
  assert.ok(done.ok && done.closed);
  assert.equal(state.positions[0].exitReason, "manual");
  reconcile(state);
});

test("risk limits cap open positions", () => {
  const state = newState({ maxOpenPositions: 1, maxEntriesPerCycle: 5, minMinutesBetweenEntries: 0 });
  state.status = "running";
  const tokens = (at) => [
    token({ observedAt: at }),
    token({ mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", symbol: "TWO", observedAt: at }),
    ...fillers(at),
  ];
  const auth = { ...safe, "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": safe[MINT] };
  runCycle(state, { tokens: tokens(T0), solPrice: 150, authorities: auth }, T0);
  const r = runCycle(state, { tokens: tokens(T0 + 60e3), solPrice: 150, authorities: auth }, T0 + 60e3);
  assert.deepEqual(r.entries.map((e) => e.action).sort(), ["opened", "refused"]);
  assert.match(r.entries.find((e) => e.action === "refused").reason, /max 1 open/);
});

test("config validation", () => {
  assert.deepEqual(validateConfig({}), []);
  assert.ok(validateConfig({ riskPerTradePct: 0.05 }).length);
  assert.ok(validateConfig({ partialTakeProfitPct: 2 }).length);
  assert.equal(SOL_MINT.length, 43);
});

test("Jupiter audit maps revoked, active, and unknown authorities", async () => {
  const { auditsFromJupiter } = await import("./data.js");
  const out = auditsFromJupiter(
    [
      { id: "BONK", audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: 30.4 } },
      { id: "USDC", mintAuthority: "BJE5", freezeAuthority: "7dGb", audit: { topHoldersPercentage: 24.8 } },
      { id: "NEW", audit: {} },
      { nope: true },
    ],
    1,
  );
  assert.deepEqual(out.BONK, { mintAuthorityActive: false, freezeAuthorityActive: false, holderTopPct: 0.304, holderCount: null, organicScore: null, checkedAt: 1 });
  assert.equal(out.USDC.mintAuthorityActive, true);
  assert.equal(out.USDC.freezeAuthorityActive, true);
  assert.deepEqual([out.NEW.mintAuthorityActive, out.NEW.holderTopPct], [null, null]);
  assert.equal(Object.keys(out).length, 3);
});

test("orders and risk events are recorded; a disabled strategy opens nothing", () => {
  const state = newState();
  state.status = "running";
  runCycle(state, market(T0), T0);
  runCycle(state, market(T0 + 60e3), T0 + 60e3);
  assert.equal(state.orders[0].side, "buy");
  assert.equal(state.orders[0].status, "filled");
  assert.equal(state.orders[0].positionId, state.positions[0].id);
  runCycle(state, market(T0 + 120e3, { priceUsd: 0.008 }), T0 + 120e3);
  assert.equal(state.orders[0].side, "sell");
  assert.equal(state.orders[0].reason, "stop_loss");
  assert.ok(state.lastTokens.length >= 1 && state.lastTokens[0].signal);
  const last = state.equityHistory.at(-1);
  assert.ok("cash" in last && "realized" in last);

  const off = newState();
  off.status = "running";
  off.strategyEnabled = false;
  runCycle(off, market(T0), T0);
  assert.equal(runCycle(off, market(T0 + 60e3), T0 + 60e3).entries.length, 0);

  const stale = newState();
  stale.status = "running";
  runCycle(stale, market(T0), T0);
  runCycle(stale, market(T0 - 3600e3), T0 + 60e3);
  assert.ok(stale.riskEvents.some((e) => e.kind === "entry_refused" && /stale/.test(e.reason)));
});

test("no re-entry into a token within 24 hours of its stop loss", () => {
  const s = newState();
  const now = 1_800_000_000_000;
  s.positions.push({ id: 1, mint: "FixtureMint11111111111111111111111111111111", status: "closed", exitReason: "stop_loss", closedAt: now - 3600e3, quantity: 0, costBasis: 0, realized: -5 });
  const blocked = sizeEntry(s, "FixtureMint11111111111111111111111111111111", now);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reasons.join(), /stopped out of this token/);
  assert.equal(sizeEntry(s, "FixtureMint11111111111111111111111111111111", now + 24 * 3600e3).allowed, true);
  assert.equal(sizeEntry(s, "FixtureOther1111111111111111111111111111111", now).allowed, true);
});

test("one buy per pass, the best score first, then a pause", () => {
  const state = newState();
  state.status = "running";
  const two = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";
  const tokens = (at) => [token({ observedAt: at }), token({ mint: two, symbol: "TWO", observedAt: at, volume24h: 9_000_000 }), ...fillers(at)];
  const auth = { ...safe, [two]: safe[MINT] };
  runCycle(state, { tokens: tokens(T0), solPrice: 150, authorities: auth }, T0);
  const r = runCycle(state, { tokens: tokens(T0 + 60e3), solPrice: 150, authorities: auth }, T0 + 60e3);
  assert.equal(r.entries.length, 1);
  const bought = r.entries[0].mint;
  const scores = Object.fromEntries(r.signals.map((x) => [x.mint, x.score]));
  assert.equal(bought, scores[two] > scores[MINT] ? two : MINT);
  const paused = runCycle(state, { tokens: tokens(T0 + 5 * 60e3), solPrice: 150, authorities: auth }, T0 + 5 * 60e3);
  assert.equal(paused.entries.length, 0);
  const later = runCycle(state, { tokens: tokens(T0 + 11 * 60e3), solPrice: 150, authorities: auth }, T0 + 11 * 60e3);
  assert.equal(later.entries.filter((e) => e.action === "opened").length, 1);
});

test("timing filters hold buys that chase a spike or catch a dump", async () => {
  const { entryTimingProblem } = await import("./engine.js");
  assert.equal(entryTimingProblem({}), null);
  assert.match(entryTimingProblem({ priceChange5m: 20 }), /chasing/);
  assert.match(entryTimingProblem({ priceChange1h: 80 }), /chasing/);
  assert.match(entryTimingProblem({ priceChange5m: -8 }), /falling/);
  assert.match(entryTimingProblem({ buys5m: 10, sells5m: 30 }), /more sells/);
  assert.equal(entryTimingProblem({ buys5m: 2, sells5m: 5 }), null, "too few trades to judge");
  assert.equal(entryTimingProblem({ priceChange5m: 3, priceChange1h: 20, buys5m: 40, sells5m: 30 }), null);
});

test("positions keep a thinned price path for the chart", async () => {
  const { recordPath } = await import("./engine.js");
  const p = { path: [[0, 1]] };
  recordPath(p, 30e3, 2);
  assert.equal(p.path.length, 1, "less than a minute apart is skipped");
  recordPath(p, 30e3, 2, true);
  assert.equal(p.path.length, 2, "a sale is always recorded");
  for (let i = 2; i < 400; i++) recordPath(p, i * 60e3, i);
  assert.ok(p.path.length <= 240);
  assert.deepEqual(p.path[0], [0, 1], "the entry point stays");
  assert.equal(p.path[p.path.length - 1][1], 399, "the latest point stays");
  for (let i = 1; i < p.path.length; i++) assert.ok(p.path[i][0] > p.path[i - 1][0]);
});
