import assert from "node:assert/strict";
import { test } from "node:test";

import { FEATURES } from "./dataset.js";
import { newState, runCycle } from "./engine.js";
import { runShadows } from "./learning.js";
import { modelInfo, predict, validateModel } from "./model.js";

// One tree: buy_ratio_5m <= 0.6 goes left (-1), else right (+1); missing goes right.
const stump = (threshold = 0.6) => ({
  kind: "atlas-gbdt",
  version: "t1",
  features: FEATURES,
  base: 0,
  threshold,
  trees: [{ f: [FEATURES.indexOf("buy_ratio_5m"), 0, 0], t: [0.6, 0, 0], l: [1, -1, -1], r: [2, -1, -1], v: [0, -1, 1], d: [0, 0, 0], m: ["n", "-", "-"] }],
});
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

test("tree evaluation follows splits and missing-value rules", () => {
  const m = stump();
  assert.ok(validateModel(m));
  assert.equal(predict(m, { buy_ratio_5m: 0.5 }), sigmoid(-1));
  assert.equal(predict(m, { buy_ratio_5m: 0.9 }), sigmoid(1));
  assert.equal(predict(m, {}), sigmoid(1), "missing goes the default way");
  m.trees[0].m[0] = "-";
  assert.equal(predict(m, {}), sigmoid(-1), "with rule '-' missing counts as 0");
  assert.equal(modelInfo(m).trees, 1);
});

test("malformed models are refused", () => {
  assert.throws(() => validateModel({ kind: "other" }), /not an ATLAS model/);
  const loop = stump();
  loop.trees[0].l[0] = 0;
  assert.throws(() => validateModel(loop), /child index/);
  assert.throws(() => validateModel({ ...stump(), threshold: 1 }), /threshold/);
});

function market(now, buyRatio) {
  const token = (mint, extra = {}) => ({ mint, symbol: mint.slice(0, 4), priceUsd: 1, liquidityUsd: 500_000, volume24h: 2_000_000, priceChange24h: 40, observedAt: now, ...extra });
  const main = token("FixtureMint11111111111111111111111111111111", { buys5m: buyRatio * 100, sells5m: (1 - buyRatio) * 100 });
  return {
    tokens: [main, token("FixtureFiller1111111111111111111111111111111", { priceChange24h: -5 }), token("FixtureFiller2222222222222222222222222222222", { priceChange24h: -5 })],
    solPrice: 106,
    authorities: { [main.mint]: { mintAuthorityActive: false, freezeAuthorityActive: false, holderTopPct: 0.2 } },
    smartMoney: { [main.mint]: { buyers: 3, sellers: 0, lastBuyAt: now } },
  };
}

function freshState(now) {
  const s = newState();
  s.status = "running";
  s.solPrices = [100, 101, 102, 103, 104, 105].map((price, i) => ({ at: now - (6 - i) * 60e3, price }));
  return s;
}

test("the model gate removes live buys the model rejects, and only then", () => {
  const now = 10 * 86400e3;
  const mint = "FixtureMint11111111111111111111111111111111";
  const plain = freshState(now);
  runCycle(plain, market(now, 0.3), now);
  assert.equal(plain.positions.length, 1, "without a model the strong signal buys");

  const gated = freshState(now);
  gated.strategy = { modelGate: true };
  runCycle(gated, { ...market(now, 0.3), model: stump() }, now);
  const signal = gated.lastSignals.find((x) => x.mint === mint);
  assert.equal(signal.model.pass, false);
  assert.equal(signal.action, "WAIT");
  assert.equal(gated.positions.length, 0);

  const approved = freshState(now);
  approved.strategy = { modelGate: true };
  runCycle(approved, { ...market(now, 0.9), model: stump() }, now);
  assert.equal(approved.positions.length, 1);
});

test("the model's shadow book buys what the model likes and restarts on a new version", () => {
  const now = 10 * 86400e3;
  const s = freshState(now);
  s.strategyEnabled = false;
  const snap = { ...market(now, 0.9), model: stump() };
  runCycle(s, snap, now);
  runShadows(s, snap, now);
  assert.equal(s.learning.model.version, "t1");
  assert.equal(s.learning.model.book.positions.length, 1);
  assert.equal(s.positions.length, 0, "the live account is untouched");
  const next = { ...snap, model: { ...stump(), version: "t2" } };
  runShadows(s, next, now + 60e3);
  assert.equal(s.learning.model.version, "t2");
});
