import assert from "node:assert/strict";
import { test } from "node:test";

import { FEATURES, HORIZON_MS, SAMPLE_EVERY_MS, featuresFor, newDataset, recordSamples, takeDone, unpricedMints, updateLabels } from "./dataset.js";

const MIN = 60_000;
const token = (mint, price, extra = {}) => ({ mint, symbol: mint.slice(0, 3), priceUsd: price, liquidityUsd: 50_000, volume24h: 200_000, priceChange24h: 12, ...extra });

test("features cover the fixed list and missing data stays null", () => {
  const x = featuresFor(token("AAA", 1), null, {}, undefined, null, 0);
  assert.deepEqual(Object.keys(x), FEATURES);
  assert.equal(x.price_change_5m, null);
  assert.equal(x.mint_authority, null);
  assert.equal(x.smart_buyers, 0);
  assert.equal(x.log_liquidity, Math.round(Math.log10(50_001) * 1e4) / 1e4);
});

test("samples every 5 minutes per liquid token, never thin ones", () => {
  const ds = newDataset();
  const snap = { tokens: [token("AAA", 1), token("THIN", 1, { liquidityUsd: 500 })] };
  assert.equal(recordSamples(ds, snap, [], null, {}, 0), 1);
  assert.equal(recordSamples(ds, snap, [], null, {}, SAMPLE_EVERY_MS - 1), 0);
  assert.equal(recordSamples(ds, snap, [], null, {}, SAMPLE_EVERY_MS), 1);
});

test("a +20% move before -15% is a win; -15% first is a loss; returns are kept", () => {
  const ds = newDataset();
  recordSamples(ds, { tokens: [token("WIN", 1), token("LOSE", 1)] }, [], null, {}, 0);
  updateLabels(ds, { WIN: 1.1, LOSE: 0.8 }, 5 * MIN);
  updateLabels(ds, { WIN: 1.25, LOSE: 1.3 }, 15 * MIN);
  updateLabels(ds, { WIN: 0.9, LOSE: 1.3 }, 30 * MIN);
  assert.equal(takeDone(ds).length, 0, "nothing finishes before the horizon");
  updateLabels(ds, { WIN: 0.95, LOSE: 1.3 }, HORIZON_MS);
  const rows = Object.fromEntries(takeDone(ds).map((r) => [r.mint, r]));
  assert.equal(rows.WIN.y, 1);
  assert.equal(rows.WIN.first, "up");
  assert.equal(rows.WIN.minutesToFirst, 15);
  assert.equal(rows.WIN.r5, 0.1);
  assert.equal(rows.WIN.r60, -0.05);
  assert.equal(rows.LOSE.y, 0);
  assert.equal(rows.LOSE.first, "down");
  assert.equal(rows.LOSE.max_up, 0.3);
  assert.equal(ds.pending.length, 0);
});

test("a token that stops being priced is labeled stale, and is asked for separately", () => {
  const ds = newDataset();
  recordSamples(ds, { tokens: [token("GONE", 1)] }, [], null, {}, 0);
  assert.deepEqual(unpricedMints(ds, []), ["GONE"]);
  updateLabels(ds, {}, HORIZON_MS);
  const [row] = takeDone(ds);
  assert.equal(row.stale, true);
  assert.equal(row.y, 0);
  assert.equal(ds.stats.stale, 1);
});
