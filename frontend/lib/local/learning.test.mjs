import assert from "node:assert/strict";
import { test } from "node:test";

import { WEIGHTS, newState, runCycle } from "./engine.js";
import {
  BOUNDS,
  MIN_AGE_MS,
  MIN_TRADES,
  bookStats,
  ensureLearning,
  evaluate,
  factorStats,
  learningStep,
  liveParams,
  mutate,
  nudgeWeights,
  revert,
  runShadows,
  sanitize,
  stepToward,
} from "./learning.js";

const DAY = 24 * 3600e3;
const total = (w) => Object.values(w).reduce((a, b) => a + b, 0);
const seq = (...values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

function closed(id, closedAt, realized, factors = {}) {
  return { id, mint: `M${id}`, status: "closed", closedAt, realized, entryCost: 50, entryFactors: factors, quantity: 0, costBasis: 0 };
}

test("a new account gets a champion and five seeded challengers", () => {
  const s = newState();
  const learning = ensureLearning(s, 1000);
  assert.equal(learning.variants.length, 6);
  assert.equal(learning.variants.filter((v) => v.origin === "live").length, 1);
  assert.deepEqual(learning.variants[0].params, sanitize(liveParams(s)));
  for (const v of learning.variants) {
    assert.equal(v.book.cash, s.startingCapital);
    assert.ok(Math.abs(total(v.params.weights) - total(WEIGHTS)) < 0.02);
  }
});

test("sanitize keeps every parameter inside its bounds", () => {
  const wild = sanitize({ weights: { smart_money: 5, onchain_momentum: -1 }, buyScore: 200, stopLossPct: 0.9, takeProfitPct: 0.01, partialTakeProfitPct: 3, trailingStopPct: 0 });
  for (const w of Object.values(wild.weights)) assert.ok(w >= BOUNDS.weight[0] && w <= BOUNDS.weight[1]);
  assert.equal(wild.buyScore, BOUNDS.buyScore[1]);
  assert.equal(wild.stopLossPct, BOUNDS.stopLossPct[1]);
  assert.ok(wild.partialTakeProfitPct < wild.takeProfitPct);
});

test("one promotion step moves each parameter at most one step", () => {
  const from = sanitize(liveParams(newState()));
  const to = sanitize({ ...from, weights: { ...from.weights, smart_money: 0.4 }, buyScore: 85, stopLossPct: 0.3 });
  const next = stepToward(from, to);
  // one step is 0.05 before the weights are renormalized to their fixed total
  assert.ok(next.weights.smart_money - from.weights.smart_money <= 0.07);
  assert.equal(next.buyScore, from.buyScore + 5);
  assert.ok(next.stopLossPct <= from.stopLossPct * 1.2 + 1e-9);
});

test("mutations stay inside the bounds", () => {
  const base = sanitize(liveParams(newState()));
  const rng = seq(0.99, 0.01, 0.5, 0.8, 0.2);
  for (let i = 0; i < 50; i++) {
    const m = mutate(base, rng);
    assert.ok(m.buyScore >= BOUNDS.buyScore[0] && m.buyScore <= BOUNDS.buyScore[1]);
    assert.ok(m.stopLossPct >= BOUNDS.stopLossPct[0] && m.stopLossPct <= BOUNDS.stopLossPct[1]);
  }
});

test("shadow books trade the snapshot without touching the live account", () => {
  const s = newState();
  s.status = "running";
  const now = 10 * DAY;
  const token = {
    mint: "FixtureMint11111111111111111111111111111111",
    symbol: "FIX",
    priceUsd: 1,
    liquidityUsd: 500000,
    volume24h: 2000000,
    priceChange24h: 40,
    observedAt: now,
  };
  s.solPrices = [100, 101, 102, 103, 104, 105].map((price, i) => ({ at: now - (6 - i) * 60e3, price }));
  const filler = (n) => ({ ...token, mint: `FixtureFiller${n}111111111111111111111111111111`.slice(0, 44), symbol: `F${n}`, priceChange24h: -5 });
  const market = {
    tokens: [token, filler(1), filler(2)],
    solPrice: 106,
    authorities: { [token.mint]: { mintAuthorityActive: false, freezeAuthorityActive: false, holderTopPct: 0.2 } },
    smartMoney: { [token.mint]: { buyers: 3, sellers: 0, lastBuyAt: now } },
  };
  s.strategyEnabled = false; // the live account must not trade in this test
  runCycle(s, market, now);
  runShadows(s, market, now);
  assert.equal(s.positions.length, 0);
  const opened = s.learning.variants.filter((v) => v.book.positions.length > 0);
  assert.ok(opened.length >= 1, "at least one shadow strategy bought the smart-money token");
  const position = opened[0].book.positions[0];
  assert.ok(position.entryFactors.smart_money >= 60);
  assert.ok(position.entryCost > 0);
});

test("no promotion without enough trades, and the reason is recorded", () => {
  const s = newState();
  const now = 5 * DAY;
  ensureLearning(s, 0);
  const entry = evaluate(s, now, { force: true, rng: seq(0.5) });
  assert.equal(entry.kind, "unchanged");
  assert.match(entry.notes.join(" "), new RegExp(`0/${MIN_TRADES} closed trades`));
  assert.deepEqual(liveParams(s).weights, WEIGHTS);
});

test("a clearly better challenger moves the live strategy one step, and revert undoes it", () => {
  const s = newState();
  const learning = ensureLearning(s, 0);
  const now = MIN_AGE_MS + DAY;
  const winner = learning.variants.find((v) => v.name === "Smart money first");
  for (let i = 0; i < MIN_TRADES; i++) winner.book.positions.push(closed(i + 1, now - DAY, 2));
  winner.book.cash += MIN_TRADES * 2;
  winner.book.snapshots = [{ at: now - 6 * DAY, equity: 500 }];
  const before = liveParams(s);
  const entry = evaluate(s, now, { force: true, rng: seq(0.5) });
  assert.equal(entry.kind, "applied");
  assert.match(entry.notes[0], /Smart money first/);
  const after = liveParams(s);
  assert.ok(after.weights.smart_money > before.weights.smart_money);
  assert.ok(after.weights.smart_money - before.weights.smart_money <= 0.07);
  // the champion copy follows the live strategy
  assert.deepEqual(learning.variants.find((v) => v.origin === "live").params, sanitize(after));
  revert(s, entry.id, now + 1);
  assert.deepEqual(sanitize(liveParams(s)), entry.before);
  assert.equal(learning.history[0].kind, "reverted");
});

test("with learning switched off the change is only suggested", () => {
  const s = newState();
  const learning = ensureLearning(s, 0);
  learning.enabled = false;
  const now = MIN_AGE_MS + DAY;
  const winner = learning.variants.find((v) => v.name === "Momentum");
  for (let i = 0; i < MIN_TRADES; i++) winner.book.positions.push(closed(i + 1, now - DAY, 2));
  winner.book.cash += MIN_TRADES * 2;
  const entry = evaluate(s, now, { force: true, rng: seq(0.5) });
  assert.equal(entry.kind, "suggested");
  assert.deepEqual(liveParams(s).weights, WEIGHTS);
});

test("factors that line up with losses lose weight", () => {
  const s = newState();
  ensureLearning(s, 0);
  const now = 2 * DAY;
  for (let i = 0; i < 40; i++) {
    const momentum = i % 2 ? 90 : 30;
    s.positions.push(closed(i + 1, now - 3600e3, momentum > 50 ? -5 : 4, { onchain_momentum: momentum, token_safety: 70 }));
  }
  const stats = factorStats(s, now);
  assert.equal(stats.onchain_momentum.samples, 40);
  assert.ok(stats.onchain_momentum.correlation < -0.9);
  assert.ok(stats.onchain_momentum.avgScoreLosers > stats.onchain_momentum.avgScoreWinners);
  const { weights, changes } = nudgeWeights(WEIGHTS, stats);
  assert.ok(weights.onchain_momentum < WEIGHTS.onchain_momentum);
  assert.ok(weights.onchain_momentum >= WEIGHTS.onchain_momentum * 0.9 - 1e-9);
  assert.match(changes.join(), /onchain_momentum -10%/);
});

test("the weakest challenger is replaced by a mutation after it had a fair chance", () => {
  const s = newState();
  const learning = ensureLearning(s, 0);
  const now = 2 * MIN_AGE_MS + DAY;
  const loser = learning.variants.find((v) => v.name === "Wide exits");
  loser.book.cash -= 100;
  const ids = learning.variants.map((v) => v.id);
  evaluate(s, now, { force: true, rng: seq(0.3, 0.7) });
  assert.equal(learning.variants.length, 6);
  assert.ok(!learning.variants.some((v) => v.name === "Wide exits"));
  assert.ok(learning.variants.some((v) => v.origin === "mutation" && !ids.includes(v.id)));
});

test("bookStats measures the 7-day return and drawdown", () => {
  const book = { positions: [closed(1, 9 * DAY, 10)], snapshots: [{ at: 3 * DAY, equity: 500 }, { at: 4 * DAY, equity: 600 }, { at: 5 * DAY, equity: 450 }], cash: 550, startingCapital: 500, trades: [], equityHistory: [] };
  const stats = bookStats(book, 10 * DAY);
  assert.equal(stats.closedTrades, 1);
  assert.equal(stats.return, 0.1);
  assert.equal(stats.maxDrawdown, 0.25);
  assert.equal(stats.fitness, round(0.1 - 0.125));
});

test("learningStep evaluates at most once a day", () => {
  const s = newState();
  ensureLearning(s, 0);
  s.lastRegime = null;
  const market = { tokens: [], solPrice: 100, authorities: {} };
  assert.equal(learningStep(s, market, 1000), null);
  assert.ok(learningStep(s, market, DAY + 1000));
  assert.equal(learningStep(s, market, DAY + 2000), null);
});

function round(x) {
  return Math.round(x * 1e4) / 1e4;
}
