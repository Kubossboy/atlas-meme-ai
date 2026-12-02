import assert from "node:assert/strict";
import test from "node:test";

import { HELIUS_MONTHLY_BUDGET, count, heliusDailyAllowance, heliusNearCap, heliusPassBudget, newUsage, usageReport } from "./usage.js";

const at = (iso) => Date.parse(iso);

test("day counters roll over and keep history; month credits roll over", () => {
  const u = newUsage(at("2026-12-01T10:00:00Z"));
  count(u, "rowsWritten", 50, at("2026-12-01T10:00:00Z"));
  count(u, "heliusCredits", 100, at("2026-12-01T10:00:00Z"));
  count(u, "rowsWritten", 5, at("2026-12-02T00:01:00Z"));
  assert.equal(u.today.rowsWritten, 5);
  assert.equal(u.history[0].day, "2026-12-01");
  assert.equal(u.history[0].rowsWritten, 50);
  assert.equal(u.monthHelius, 100);
  count(u, "heliusCredits", 1, at("2027-01-01T00:00:00Z"));
  assert.equal(u.monthHelius, 1);
});

test("Helius allowance spreads the remaining budget over the days left", () => {
  const u = newUsage(at("2026-12-01T00:00:00Z"));
  assert.equal(heliusDailyAllowance(u, at("2026-12-01T00:00:00Z")), Math.floor(HELIUS_MONTHLY_BUDGET / 31));
  u.monthHelius = 600_000; // spent before today
  assert.equal(heliusDailyAllowance(u, at("2026-12-22T12:00:00Z")), Math.floor(300_000 / 10));
});

test("pass budget stops at today's allowance and is capped per pass", () => {
  const now = at("2026-12-10T12:00:00Z");
  const u = newUsage(now);
  assert.equal(heliusPassBudget(u, now), 20);
  count(u, "heliusCredits", heliusDailyAllowance(u, now), now);
  assert.equal(heliusPassBudget(u, now), 0);
});

test("never spends more than the monthly budget in a simulated busy month", () => {
  let now = at("2026-12-01T00:00:00Z");
  const u = newUsage(now);
  for (; now < at("2027-01-01T00:00:00Z"); now += 60_000) {
    if (!heliusNearCap(u, now)) count(u, "heliusCredits", 5, now); // webhook traffic, paused near the cap
    count(u, "heliusCredits", heliusPassBudget(u, now), now); // polling uses all it is given
  }
  // the webhook alone is 223k; polling fills the rest but stays under budget
  assert.ok(u.monthHelius <= HELIUS_MONTHLY_BUDGET, String(u.monthHelius));
});

test("report projects the day and lists every limit", () => {
  const now = at("2026-12-02T06:00:00Z");
  const u = newUsage(at("2026-12-02T00:00:00Z"));
  count(u, "rowsWritten", 1000, now);
  const r = usageReport(u, now);
  const rows = r.limits.find((l) => l.id === "rows_written");
  assert.equal(rows.used, 1000);
  assert.equal(rows.projected, 4000);
});

test("a meter started mid-day projects from its own start", () => {
  const start = at("2026-12-02T12:00:00Z");
  const u = newUsage(start);
  count(u, "rowsWritten", 100, start);
  const r = usageReport(u, at("2026-12-02T13:00:00Z"));
  assert.equal(r.limits.find((l) => l.id === "rows_written").projected, 2400);
});
