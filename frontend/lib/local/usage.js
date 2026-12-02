// Free-plan usage meter for the Cloudflare deployment. Counts what the
// engine spends per UTC day (Cloudflare limits are daily) and per UTC month
// (Helius credits are monthly), and paces Helius so a month never runs over.

/** Free plan limits (Cloudflare Workers Free and Helius Free, checked 2026-12). */
export const LIMITS = {
  // Cloudflare, per UTC day
  doRequests: 100_000,
  rowsWritten: 100_000,
  rowsRead: 5_000_000,
  // Helius, per calendar month
  heliusCredits: 1_000_000,
};

/** Helius credits the engine may spend in a month; the rest is headroom for manual use. */
export const HELIUS_MONTHLY_BUDGET = 900_000;
/** Above this share of the monthly budget the webhook is paused until the next month. */
export const WEBHOOK_PAUSE_SHARE = 0.95;
const KEEP_DAYS = 35;
const DAILY = ["doRequests", "alarms", "apiRequests", "webhooks", "rowsWritten", "rowsRead", "heliusCredits", "external"];

const dayKey = (now) => new Date(now).toISOString().slice(0, 10);
const monthKey = (now) => new Date(now).toISOString().slice(0, 7);

export function newUsage(now = Date.now()) {
  return { day: dayKey(now), month: monthKey(now), since: now, today: zero(), monthHelius: 0, history: [] };
}

function zero() {
  return Object.fromEntries(DAILY.map((k) => [k, 0]));
}

/** Starts a new day or month when the UTC date has moved on. */
export function rollover(u, now = Date.now()) {
  const day = dayKey(now);
  if (u.day !== day) {
    u.history = [{ day: u.day, ...u.today }, ...(u.history ?? [])].slice(0, KEEP_DAYS);
    u.day = day;
    u.since = Date.parse(`${day}T00:00:00Z`);
    u.today = zero();
  }
  const month = monthKey(now);
  if (u.month !== month) {
    u.month = month;
    u.monthHelius = 0;
  }
  return u;
}

export function count(u, field, n = 1, now = Date.now()) {
  rollover(u, now);
  u.today[field] = (u.today[field] ?? 0) + n;
  if (field === "heliusCredits") u.monthHelius += n;
  return u;
}

function daysInMonth(now) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
}

/**
 * Helius credits allowed today: what is left of the monthly budget, spread
 * evenly over the days left in the month (today included).
 */
export function heliusDailyAllowance(u, now = Date.now(), budget = HELIUS_MONTHLY_BUDGET) {
  rollover(u, now);
  const daysLeft = daysInMonth(now) - new Date(now).getUTCDate() + 1;
  const beforeToday = u.monthHelius - u.today.heliusCredits;
  return Math.max(0, Math.floor((budget - beforeToday) / daysLeft));
}

/**
 * Helius requests one pass may make. Spending may run up to 3x the even pace
 * (wallets trade in bursts) but never past today's allowance.
 */
export function heliusPassBudget(u, now = Date.now(), cap = 20, budget = HELIUS_MONTHLY_BUDGET) {
  const left = heliusDailyAllowance(u, now, budget) - u.today.heliusCredits;
  if (left <= 0) return 0;
  const d = new Date(now);
  const minutesLeft = Math.max(1, 24 * 60 - (d.getUTCHours() * 60 + d.getUTCMinutes()));
  return Math.min(cap, left, Math.max(2, Math.floor((left / minutesLeft) * 3)));
}

/** True when the month has used so much that the webhook should pause. */
export function heliusNearCap(u, now = Date.now(), budget = HELIUS_MONTHLY_BUDGET) {
  rollover(u, now);
  return u.monthHelius >= budget * WEBHOOK_PAUSE_SHARE;
}

/** Report for the dashboard: today's use, the projection and each limit. */
export function usageReport(u, now = Date.now(), budget = HELIUS_MONTHLY_BUDGET) {
  rollover(u, now);
  const d = new Date(now);
  // Projected from the time counted today (the meter may have started mid-day), at least 15 minutes.
  const dayStart = Date.parse(`${u.day}T00:00:00Z`);
  const counted = now - Math.max(dayStart, u.since ?? dayStart);
  const dayShare = Math.max(15 * 60_000, counted) / 86_400_000;
  const project = (v) => Math.round(v / dayShare);
  const dom = d.getUTCDate() - 1 + (now - dayStart) / 86_400_000;
  return {
    day: u.day,
    month: u.month,
    today: { ...u.today },
    limits: [
      { id: "do_requests", label: "Durable Object requests", period: "day", used: u.today.doRequests, projected: project(u.today.doRequests), limit: LIMITS.doRequests },
      { id: "rows_written", label: "Storage rows written", period: "day", used: u.today.rowsWritten, projected: project(u.today.rowsWritten), limit: LIMITS.rowsWritten },
      { id: "rows_read", label: "Storage rows read", period: "day", used: u.today.rowsRead, projected: project(u.today.rowsRead), limit: LIMITS.rowsRead },
      {
        id: "helius_credits",
        label: "Helius credits",
        period: "month",
        used: u.monthHelius,
        projected: Math.round((u.monthHelius / dom) * daysInMonth(now)),
        limit: LIMITS.heliusCredits,
        budget,
        allowance_today: heliusDailyAllowance(u, now, budget),
      },
    ],
    history: (u.history ?? []).slice(0, 14),
  };
}
