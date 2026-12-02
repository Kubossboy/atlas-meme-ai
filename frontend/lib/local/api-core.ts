// The /api/v1 routes of the engine, in the FastAPI backend's shapes, shared by
// browser mode (server.ts, state in localStorage) and the Cloudflare Worker
// (cloud/, state in a Durable Object). Features that need the full server
// (X, Birdeye) answer "unavailable" like the backend does without credentials.
// Nothing here can sign or submit a transaction.

import { fetchCandles } from "./candles.js";
import { fetchTokenInfo } from "./tokeninfo.js";
import { count, heliusPassBudget, usageReport } from "./usage.js";
import { DEFAULTS, WEIGHTS, closePosition, portfolio, replayCash, validateConfig } from "./engine.js";
import {
  EVALUATE_EVERY_MS,
  MIN_AGE_MS,
  MIN_LEAD,
  MIN_TRADES,
  WINDOW_MS,
  bookStats,
  ensureLearning,
  evaluate,
  factorStats,
  liveParams,
  revert,
  sanitize,
} from "./learning.js";
import { MAX_WALLETS, SMART_WINDOW_MS, isAddress, smartMoney } from "./wallets.js";

export type ApiContext = {
  mode: "browser" | "cloud";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state: any;
  /** Persist the state (browser: localStorage; cloud: after the request). */
  save(): void;
  /** Start an engine pass soon. */
  runNow(): Promise<void>;
  pollWalletsSoon(): void;
  runnerStatus(): { busy: boolean; lastRunAt: number | null; lastError: string | null };
  heliusConfigured: boolean;
  /** The Helius key for read-only lookups (top holders); empty when none is set. */
  heliusKey?: () => string | Promise<string>;
  emit(...channels: string[]): void;
};

export class LocalApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const SERVER_ONLY = "needs the full server version (see docs/FREE_HOSTING.md)";
/** Candle responses and pool lookups, shared across requests in this process. */
const CANDLE_CACHE: Any = {};
const TOKEN_INFO_CACHE: Any = {};

const STRATEGY_NAME = "browser-multi-factor";
const str = (x: unknown) => (x == null || (typeof x === "number" && !Number.isFinite(x)) ? null : String(x));
const iso = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString() : null);

// snake_case API names <-> engine config names
const SETTINGS: Record<string, string> = {
  starting_capital_usd: "startingCapital",
  risk_per_trade_pct: "riskPerTradePct",
  max_risk_per_trade_pct: "maxRiskPerTradePct",
  max_portfolio_exposure_pct: "maxPortfolioExposurePct",
  max_open_positions: "maxOpenPositions",
  max_entries_per_cycle: "maxEntriesPerCycle",
  min_minutes_between_entries: "minMinutesBetweenEntries",
  max_position_pct: "maxPositionPct",
  daily_loss_limit_pct: "dailyLossLimitPct",
  min_order_usd: "minOrderUsd",
  min_liquidity_usd: "minLiquidityUsd",
  stop_loss_pct: "stopLossPct",
  partial_take_profit_pct: "partialTakeProfitPct",
  partial_take_profit_fraction: "partialTakeProfitFraction",
  take_profit_pct: "takeProfitPct",
  trailing_stop_pct: "trailingStopPct",
  max_holding_hours: "maxHoldingHours",
  max_quote_age_seconds: "maxQuoteAgeSeconds",
  base_slippage_bps: "baseSlippageBps",
  latency_ms: "latencyMs",
  latency_drift_bps_per_second: "latencyDriftBpsPerSecond",
  max_price_impact_pct: "maxPriceImpactPct",
  swap_fee_bps: "swapFeeBps",
  network_fee_usd: "networkFeeUsd",
  priority_fee_usd: "priorityFeeUsd",
};
const INT_SETTINGS = new Set(["max_open_positions", "max_entries_per_cycle", "min_minutes_between_entries", "max_holding_hours", "max_quote_age_seconds", "latency_ms"]);

function publicSettings(config: Any) {
  return Object.fromEntries(
    Object.entries(SETTINGS).map(([api, key]) => [api, INT_SETTINGS.has(api) ? config[key] : String(config[key])]),
  );
}

function page<T>(items: T[], url: URL, detailOk: string, detailEmpty: string) {
  const pageNo = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const size = Math.min(100, Math.max(1, Number(url.searchParams.get("page_size") ?? 50)));
  const slice = items.slice((pageNo - 1) * size, pageNo * size);
  return {
    items: slice,
    page: pageNo,
    page_size: size,
    total: items.length,
    status: slice.length ? "ok" : "unavailable",
    detail: slice.length ? detailOk : detailEmpty,
  };
}

function botPayload(ctx: ApiContext) {
  const s = ctx.state;
  const engines: Record<string, string> = {
    running: "paper entries and exits",
    paused: "exits only; no new entries",
    stopped: "marking only; no paper orders",
  };
  return {
    state: s.status,
    engines: engines[s.status] ?? engines.stopped,
    detail:
      ctx.mode === "cloud"
        ? "Cloud mode: the engine runs every 60 seconds on Cloudflare, also when no one has the page open. Fills are simulated; nothing is signed."
        : "Browser mode: the engine runs every 60 seconds while a dashboard tab is open. Fills are simulated; nothing is signed.",
  };
}

function health(ctx: ApiContext) {
  const s = ctx.state;
  const { lastRunAt, lastError, busy } = ctx.runnerStatus();
  const cloud = ctx.mode === "cloud";
  const age = lastRunAt ? Math.round((Date.now() - lastRunAt) / 1000) : null;
  const workerOk = busy || (age !== null && age < 150);
  return {
    service: "atlas-meme-ai",
    phase: 7,
    version: ctx.mode,
    execution_mode: "paper",
    paper_only: true,
    live_trading_enabled: false,
    status: workerOk && !lastError ? "ok" : "degraded",
    checks: {
      database: { status: "ok", detail: cloud ? "Cloudflare Durable Object storage" : "this browser's storage" },
      redis: { status: "ok", detail: `not used in ${ctx.mode} mode` },
      worker: {
        status: workerOk ? "ok" : "stale",
        detail: lastError ? `last cycle failed: ${lastError}` : cloud ? "engine runs on Cloudflare every minute" : "engine runs in this tab",
        last_heartbeat: iso(lastRunAt),
        age_seconds: age ?? undefined,
      },
    },
    time: new Date().toISOString(),
    _cycles: (s.equityHistory as Any[]).length,
  };
}

const PROVIDERS: { id: string; kind: string; key: string }[] = [
  { id: "dexscreener", kind: "market", key: "dexscreener" },
  { id: "jupiter", kind: "price", key: "sol_price" },
  { id: "jupiter_audit", kind: "token audit", key: "token_audit" },
  { id: "helius", kind: "wallet activity", key: "helius" },
];

function providerRows(ctx: ApiContext) {
  const s = ctx.state;
  const noKey = "add your Helius API key in Settings";
  const rows = PROVIDERS.map((p) => {
    const raw: string | undefined = s.providers?.[p.key]?.status;
    const live = typeof raw === "string" && raw.startsWith("live");
    let detail = raw ?? "not checked yet";
    if (p.key === "helius" && !raw) detail = ctx.heliusConfigured ? "key saved; first poll on the next cycle" : noKey;
    return { id: p.id, kind: p.kind, status: raw ? (live ? "live" : "unavailable") : "unavailable", detail };
  });
  for (const id of ["solana_rpc", "birdeye", "x"]) {
    rows.push({ id, kind: "server only", status: "unavailable", detail: SERVER_ONLY });
  }
  return rows;
}

function modules(ctx: ApiContext) {
  const s = ctx.state;
  const live = (id: string, name: string, detail: string) => ({ id, name, status: "live", detail });
  const off = (id: string, name: string) => ({ id, name, status: "unavailable", detail: SERVER_ONLY });
  return [
    live("data_collection", "Data Collection Engine", `${s.lastTokens.length} tokens in the last pass`),
    String(s.providers?.helius?.status ?? "").startsWith("live")
      ? live("smart_wallet_intelligence", "Smart Wallet Intelligence", `${(s.watchlist ?? []).length} watched wallets via Helius`)
      : { id: "smart_wallet_intelligence", name: "Smart Wallet Intelligence", status: "unavailable", detail: "add a Helius key and wallets in Settings" },
    off("social_intelligence", "X / Social Intelligence"),
    live("token_discovery", "Token Discovery Engine", "DexScreener profiles and boosts"),
    live("onchain_analytics", "On-chain Analytics", "Jupiter token audit: mint, freeze, top holders"),
    live("ai_decision", "AI Decision Engine", `${s.lastSignals.length} scored signals`),
    live("risk_management", "Risk Management Engine", "entry limits and exits"),
    live("paper_execution", "Paper Trading Execution Engine", `${s.orders.length} simulated orders`),
    live("portfolio_analytics", "Portfolio and Performance Analytics", `${s.equityHistory.length} snapshots`),
    live("web_dashboard", "Web Dashboard", `${ctx.mode} mode`),
    live("monitoring", "Monitoring and Administration", "activity log and provider status"),
  ];
}

function positionRow(s: Any, p: Any) {
  const mark = p.lastPrice ?? p.entryPrice;
  const value = mark == null ? null : p.quantity * mark;
  const slippage = (s.trades as Any[]).filter((t) => t.positionId === p.id).reduce((a, t) => a + (t.slippage ?? 0), 0);
  return {
    id: p.id,
    mint: p.mint,
    symbol: p.symbol,
    status: p.status,
    quantity: str(p.quantity),
    initial_quantity: str(p.initialQuantity),
    entry_price: str(p.entryPrice),
    last_price: str(p.lastPrice),
    last_marked_at: iso(p.lastMarkedAt),
    market_value_usd: str(value),
    cost_basis_usd: str(p.costBasis),
    unrealized_pnl_usd: p.status === "open" && value != null ? str(value - p.costBasis) : null,
    realized_pnl_usd: str(p.realized),
    fees_usd: str(p.fees),
    slippage_usd: str(slippage),
    stop_price: str(p.stopPrice),
    partial_take_profit_price: str(p.partialTakeProfitPrice),
    take_profit_price: str(p.takeProfitPrice),
    trailing_stop_pct: str(p.trailingPct),
    high_water_price: str(p.highWater),
    partial_taken: p.partialTaken,
    exit_reason: p.exitReason,
    signal_id: null,
    opened_at: iso(p.openedAt),
    closed_at: iso(p.closedAt),
  };
}

function signalRow(sig: Any, index: number) {
  const at = sig.at ?? Date.now();
  return {
    id: Math.floor(at / 1000) * 100 + index,
    mint: sig.mint,
    symbol: sig.symbol,
    action: sig.action,
    created_at: iso(at),
    scores: {
      score: sig.score,
      confidence: sig.confidence,
      risk_score: sig.safety == null ? null : Math.round((100 - sig.safety) * 100) / 100,
      reasons: sig.reasons,
      factors: sig.factors.map((f: Any) => ({ ...f, note: f.used ? "" : "no data" })),
      missing_factors: sig.factors.filter((f: Any) => !f.used).map((f: Any) => f.factor),
    },
    evidence: {
      confirmed_facts: sig.risk?.confirmed ?? [],
      risk_indicators: sig.risk?.indicators ?? [],
      unknown: sig.risk?.unknown ?? [],
    },
  };
}

function tradeStats(realized: number[], capital: number) {
  const wins = realized.filter((x) => x > 0);
  const losses = realized.filter((x) => x <= 0);
  const gp = wins.reduce((a, b) => a + b, 0);
  const gl = -losses.reduce((a, b) => a + b, 0);
  const total = realized.reduce((a, b) => a + b, 0);
  return {
    closed_trades: realized.length,
    wins: wins.length,
    losses: losses.length,
    win_rate: realized.length ? String(wins.length / realized.length) : null,
    total_realized_pnl: String(total),
    roi: capital > 0 ? String(total / capital) : null,
    profit_factor: gl > 0 ? String(gp / gl) : null,
    average_win: wins.length ? String(gp / wins.length) : null,
    average_loss: losses.length ? String(-gl / losses.length) : null,
  };
}

function maxDrawdown(series: number[]) {
  if (!series.length) return null;
  let peak = series[0];
  let worst = 0;
  for (const v of series) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, (peak - v) / peak);
  }
  return worst;
}

function freshQuote(s: Any, mint: string) {
  const t = (s.lastTokens as Any[]).find((x) => x.mint === mint);
  if (!t) return null;
  return { priceUsd: t.priceUsd, liquidityUsd: t.liquidityUsd, ageSeconds: (Date.now() - t.observedAt) / 1000 };
}

export async function handleApi(ctx: ApiContext, method: string, path: string, body: unknown): Promise<unknown> {
  const s = ctx.state;
  const { emit, save } = ctx;
  const runNow = () => ctx.runNow();
  const pollWalletsSoon = () => ctx.pollWalletsSoon();
  const readKey = () => ctx.heliusConfigured;
  const where = ctx.mode === "cloud" ? "on Cloudflare" : "in this browser";
  const url = new URL(path, "http://browser.local");
  const p = url.pathname.replace(/^\/api\/v1/, "");
  const m = method.toUpperCase();

  if (p === "/system/status") {
    return {
      username: ctx.mode === "cloud" ? "cloud" : "this browser",
      health: health(ctx),
      modules: modules(ctx),
      providers: providerRows(ctx),
      execution: {
        mode: "paper",
        live_submission: "disabled",
        signing: "disabled",
        paper_ledger: "active",
        detail: `Paper ledger ${where}. Live order submission and transaction signing do not exist.`,
      },
      bot: botPayload(ctx),
      retention: { status: "ok", detail: `${ctx.mode} mode keeps the last 300 events and 500 orders` },
    };
  }
  const control = p.match(/^\/system\/(start|pause|stop)$/);
  if (control && m === "POST") {
    s.status = { start: "running", pause: "paused", stop: "stopped" }[control[1] as "start"];
    s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "control", text: `bot ${s.status}` });
    save();
    if (s.status === "running") void runNow();
    emit("portfolio");
    return botPayload(ctx);
  }
  if (p === "/execution/orders") {
    throw new LocalApiError(403, "Live order submission is forbidden. ATLAS MEME AI is paper-only and has no signing or submission path.");
  }

  if (p === "/portfolio") {
    const b = portfolio(s);
    const peak = Math.max(s.startingCapital, b.equity, ...s.equityHistory.map((h: Any) => h.equity));
    return {
      status: "ok",
      detail: `paper ledger ${where}; positions marked at the latest observation`,
      cash: str(b.cash),
      equity: str(b.equity),
      positions_value: str(b.positionsValue),
      realized_pnl: str(b.realized),
      unrealized_pnl: str(b.unrealized),
      fees: str(b.fees),
      slippage: str(s.trades.reduce((a: number, t: Any) => a + (t.slippage ?? 0), 0)),
      exposure_pct: str(b.exposurePct),
      open_positions: b.openPositions,
      daily_pnl: str(b.dailyPnl),
      peak_equity: str(peak),
      drawdown_pct: str(b.drawdownPct),
      starting_capital: str(s.startingCapital),
      snapshots: s.equityHistory.length,
      ledger_check: Math.abs(s.cash - replayCash(s)) < 1e-6 ? "ok" : "mismatch",
      limits: publicSettings(s.config),
    };
  }
  if (p === "/portfolio/history") {
    const items = [...s.equityHistory].reverse().map((h: Any) => ({
      captured_at: iso(h.at),
      cash: str(h.cash),
      equity: str(h.equity),
      positions_value: str(h.positionsValue),
      realized_pnl: str(h.realized),
      unrealized_pnl: str(h.unrealized),
      fees: str(h.fees),
      daily_pnl: str(h.dailyPnl),
      drawdown_pct: str(h.drawdownPct),
      open_positions: h.openPositions ?? null,
    }));
    return page(items, url, "portfolio snapshots", "no portfolio snapshot yet");
  }
  const candleMatch = p.match(/^\/positions\/(\d+)\/candles$/);
  if (candleMatch && m === "GET") {
    const position = (s.positions as Any[]).find((x) => x.id === Number(candleMatch[1]));
    if (!position) throw new LocalApiError(404, "position not found");
    const token = (s.lastTokens as Any[] | undefined)?.find((t) => t.mint === position.mint) ?? s.marketCache?.rows?.[position.mint] ?? null;
    try {
      const result = await fetchCandles(position.mint, {
        pairUrl: token?.pairUrl ?? null,
        timeframe: url.searchParams.get("tf") ?? "5m",
        from: position.openedAt,
        to: position.closedAt ?? null,
        cache: CANDLE_CACHE,
      });
      return { ...result, source: "GeckoTerminal" };
    } catch (error) {
      throw new LocalApiError(502, `Candles unavailable: ${error instanceof Error ? error.message : "request failed"}`);
    }
  }

  if (p === "/usage" && m === "GET") {
    if (!s.usage) return { available: false, detail: "The usage meter runs in the Cloudflare deployment only." };
    return { available: true, ...usageReport(s.usage) };
  }

  const infoMatch = p.match(/^\/token-info\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  if (infoMatch && m === "GET") {
    const mint = infoMatch[1];
    // Reads are public, so the owner's Helius key is used only for tokens the bot knows.
    const known =
      (s.positions as Any[]).some((x) => x.mint === mint) || ((s.lastTokens as Any[] | undefined) ?? []).some((t) => t.mint === mint);
    const key = known && ctx.heliusKey ? await ctx.heliusKey() : "";
    const spendHelius = (n: number) => {
      if (!s.usage) return true;
      if (heliusPassBudget(s.usage, Date.now(), 20) < n) return false;
      count(s.usage, "heliusCredits", n);
      return true;
    };
    const info = (await fetchTokenInfo(mint, { heliusKey: key, cache: TOKEN_INFO_CACHE, spendHelius: spendHelius as Any })) as Any;
    if (!known && !info.top_holders) info.sources = { ...info.sources, helius: "unavailable: only for tokens the bot tracks" };
    return info;
  }

  const positionMatch = p.match(/^\/positions\/(\d+)$/);
  if (positionMatch && m === "GET") {
    const id = Number(positionMatch[1]);
    const position = (s.positions as Any[]).find((x) => x.id === id);
    if (!position) throw new LocalApiError(404, "position not found");
    const token = (s.lastTokens as Any[] | undefined)?.find((t) => t.mint === position.mint) ?? s.marketCache?.rows?.[position.mint] ?? null;
    const signal = (s.lastSignals as Any[] | undefined)?.find((x) => x.mint === position.mint) ?? null;
    return {
      ...positionRow(s, position),
      score: position.score ?? null,
      entry_confidence: position.entryConfidence ?? null,
      entry_safety: position.entrySafety ?? null,
      entry_model_p: position.entryModelP ?? null,
      entry_factors: position.entryFactors ?? {},
      entry_reasons: position.entryReasons ?? [],
      entry_cost_usd: str(position.entryCost),
      // older positions have no recorded path: fall back to their fills
      path: (position.path?.length
        ? position.path
        : (s.trades as Any[])
            .filter((t) => t.positionId === id && t.price > 0)
            .map((t) => [Math.floor(t.at / 1000), t.price])
            .sort((a: number[], b: number[]) => a[0] - b[0])
      )
        .map(([t, price]: [number, number]) => ({ time: t, price }))
        .reduce((out: Any[], point: Any, i: number, all: Any[]) => {
          // start the line at the entry when recording began later
          const opened = Math.floor((position.openedAt ?? 0) / 1000);
          if (i === 0 && position.entryPrice > 0 && opened && all[0].time - opened > 30) out.push({ time: opened, price: position.entryPrice });
          out.push(point);
          return out;
        }, []),
      fills: (s.trades as Any[])
        .filter((t) => t.positionId === id)
        .map((t) => ({ id: t.id, side: t.side, reason: t.reason, price: str(t.price), quantity: str(t.quantity), notional_usd: str(t.notional), fee_usd: str(t.fee), realized_usd: str(t.realized ?? null), executed_at: iso(t.at) })),
      token: token
        ? {
            pair_url: token.pairUrl ?? null,
            liquidity_usd: str(token.liquidityUsd),
            volume_h24: str(token.volume24h),
            price_change_h24: str(token.priceChange24h),
            price_change_h1: str(token.priceChange1h ?? null),
            market_cap: str(token.marketCap),
          }
        : null,
      signal_now: signal ? { action: signal.action, score: signal.score, reasons: signal.reasons ?? [] } : null,
    };
  }

  if (p === "/positions") {
    const status = url.searchParams.get("status") ?? "open";
    if (!["open", "closed", "all"].includes(status)) throw new LocalApiError(422, "status must be open, closed, or all");
    const rows = (s.positions as Any[]).filter((x) => status === "all" || x.status === status).map((x) => positionRow(s, x));
    return page(rows, url, `${status} paper positions`, `no ${status} paper position`);
  }
  const closeMatch = p.match(/^\/paper\/positions\/(\d+)\/close$/);
  if (closeMatch && m === "POST") {
    const id = Number(closeMatch[1]);
    const position = (s.positions as Any[]).find((x) => x.id === id);
    if (!position) throw new LocalApiError(404, "position not found");
    if (position.status !== "open") return { position_id: id, action: "already_closed" };
    const quote = freshQuote(s, position.mint);
    if (!quote) throw new LocalApiError(409, "cannot close now: no fresh price for this token; wait for the next cycle");
    const result = closePosition(s, id, quote, Date.now());
    if (!result.ok) throw new LocalApiError(409, `cannot close now: ${result.reason}`);
    save();
    emit("paper_trades", "portfolio");
    return { position_id: id, action: "manual", closed: result.closed };
  }
  if (p === "/trades") {
    const rows = (s.trades as Any[]).map((t) => ({
      id: t.id,
      order_id: null,
      position_id: t.positionId,
      mint: t.mint,
      symbol: t.symbol,
      side: t.side,
      reason: t.reason,
      price: str(t.price),
      quantity: str(t.quantity),
      notional_usd: str(t.notional),
      fee_usd: str(t.fee),
      slippage_usd: str(t.slippage),
      realized_pnl_usd: str(t.realized),
      executed_at: iso(t.at),
    }));
    return page(rows, url, "simulated paper fills", "no paper trade yet");
  }
  if (p === "/paper/orders") {
    const rows = (s.orders as Any[]).map((o) => ({
      id: o.id,
      mint: o.mint,
      symbol: o.symbol,
      side: o.side,
      reason: o.reason,
      status: o.status,
      signal_id: null,
      position_id: o.positionId,
      requested_notional_usd: str(o.requestedNotional),
      filled_quantity: str(o.filledQuantity),
      average_price: str(o.averagePrice),
      quote_price: str(o.quotePrice),
      quote_age_seconds: str(o.quoteAgeSeconds),
      failure_reason: o.failureReason,
      created_at: iso(o.createdAt),
    }));
    return page(rows, url, "simulated paper orders", "no paper order yet");
  }
  if (p === "/risk/events") {
    const rows = (s.riskEvents as Any[]).map((e) => ({
      id: e.id,
      kind: e.kind,
      reason: e.mint ? `${e.reason} (${e.mint.slice(0, 4)}…)` : e.reason,
      signal_id: null,
      token_id: null,
      created_at: iso(e.at),
    }));
    return page(rows, url, "risk decisions", "no risk event yet");
  }
  if (p === "/paper/settings") {
    if (m === "GET") return { settings: publicSettings(s.config), defaults: publicSettings(DEFAULTS) };
    if (m === "PUT") {
      const changes = (body ?? {}) as Record<string, unknown>;
      const next = { ...s.config };
      for (const [api, value] of Object.entries(changes)) {
        const key = SETTINGS[api];
        if (!key) throw new LocalApiError(422, `${api}: unknown setting`);
        if (api === "starting_capital_usd" && s.trades.length) {
          throw new LocalApiError(409, "starting capital is fixed once the ledger has trades");
        }
        next[key] = Number(value);
      }
      const camelToSnake = Object.fromEntries(Object.entries(SETTINGS).map(([a, k]) => [k, a]));
      const problems = validateConfig(next).map((text: string) => text.replace(/[a-zA-Z]+/g, (w) => camelToSnake[w] ?? w));
      if (problems.length) throw new LocalApiError(422, problems.join("; "));
      s.config = next;
      if ("starting_capital_usd" in changes) {
        s.startingCapital = next.startingCapital;
        s.cash = next.startingCapital;
      }
      save();
      return { settings: publicSettings(s.config) };
    }
  }

  if (p === "/tokens") {
    const rows = (s.lastTokens as Any[]).map((t) => ({
      mint: t.mint,
      symbol: t.symbol,
      name: t.name,
      price_usd: t.priceUsd,
      liquidity_usd: t.liquidityUsd,
      market_cap: t.marketCap,
      volume_h24: t.volume24h,
      price_change_24h: t.priceChange24h,
      dex: null,
      signal: t.signal
        ? {
            action: t.signal.action,
            score: t.signal.score,
            confidence: t.signal.confidence,
            safety_score: t.signal.safety,
            created_at: iso(t.observedAt),
          }
        : null,
      quality: "live",
      provider: "dexscreener",
      source_id: null,
      observed_at: iso(t.observedAt),
      retrieved_at: iso(t.observedAt),
    }));
    return page(rows, url, "tokens from the last pass", "no tokens collected yet; the first pass runs when the page opens");
  }
  const tokenCandles = p.match(/^\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})\/candles$/);
  if (tokenCandles && m === "GET") {
    const mint = tokenCandles[1];
    const t = ((s.lastTokens as Any[] | undefined) ?? []).find((x) => x.mint === mint);
    if (!t) throw new LocalApiError(404, "token not found in the last pass");
    try {
      const result = await fetchCandles(mint, { pairUrl: t.pairUrl ?? null, timeframe: url.searchParams.get("tf") ?? "5m", cache: CANDLE_CACHE });
      return { ...result, source: "GeckoTerminal" };
    } catch (error) {
      throw new LocalApiError(502, `Candles unavailable: ${error instanceof Error ? error.message : "request failed"}`);
    }
  }
  const tokenMatch = p.match(/^\/tokens\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  if (tokenMatch) {
    const t = (s.lastTokens as Any[]).find((x) => x.mint === tokenMatch[1]);
    if (!t) throw new LocalApiError(404, "token not found in the last pass");
    const sig = t.signal;
    return {
      mint: t.mint,
      symbol: t.symbol,
      name: t.name,
      price_usd: t.priceUsd,
      liquidity_usd: t.liquidityUsd,
      quality: "live",
      provider: "dexscreener",
      observed_at: iso(t.observedAt),
      pair_url: t.pairUrl ?? null,
      safety: sig
        ? {
            action: sig.action,
            score: sig.score,
            risk_score: Math.round((100 - sig.safety) * 100) / 100,
            factors: sig.factors,
            reasons: sig.reasons,
            evidence: { confirmed_facts: sig.risk.confirmed, risk_indicators: sig.risk.indicators, unknown: sig.risk.unknown },
          }
        : null,
    };
  }
  if (p === "/signals") {
    const rows = (s.lastSignals as Any[]).map(signalRow);
    return page(rows, url, "scored signals from the last pass", "no signals scored yet");
  }
  if (p === "/analytics/performance") {
    const r = s.lastRegime;
    return {
      status: r ? "ok" : "unavailable",
      detail: r ? "latest market regime" : "no market regime yet",
      regime: r
        ? {
            regime: r.regime,
            recommendation: r.recommendation,
            reasons: r.reasons,
            sol_return: r.solReturn ?? null,
            median_liquidity_usd: null,
            tradeable_token_count: r.tradeableTokenCount ?? null,
          }
        : null,
      observed_at: iso(r?.at),
      wallet_performance_rows: 0,
      social_performance_rows: 0,
    };
  }
  if (p === "/analytics/paper") {
    const closed = (s.positions as Any[]).filter((x) => x.status === "closed");
    const realized = closed.map((x) => x.realized as number);
    const overall = { ...tradeStats(realized, s.startingCapital), max_drawdown_pct: str(maxDrawdown(s.equityHistory.map((h: Any) => h.equity))) };
    const exitReasons: Record<string, number> = {};
    for (const x of closed) exitReasons[x.exitReason ?? "unknown"] = (exitReasons[x.exitReason ?? "unknown"] ?? 0) + 1;
    return {
      status: closed.length ? "ok" : "unavailable",
      detail: closed.length ? "closed paper positions" : "no closed paper position yet",
      overall,
      strategies: closed.length ? [{ strategy: STRATEGY_NAME, ...tradeStats(realized, s.startingCapital) }] : [],
      exit_reasons: exitReasons,
      note: "Simulated, in-sample paper results. Not evidence of real profitability.",
    };
  }
  if (p === "/strategies") {
    return page([{ id: 1, name: STRATEGY_NAME, enabled: s.strategyEnabled !== false }], url, "BUY signals of a disabled strategy are not traded", "no strategy");
  }
  if (p === "/strategies/1") {
    if (m === "PATCH") {
      s.strategyEnabled = Boolean((body as Any)?.enabled);
      save();
      return { id: 1, name: STRATEGY_NAME, enabled: s.strategyEnabled };
    }
    return {
      id: 1,
      name: STRATEGY_NAME,
      enabled: s.strategyEnabled !== false,
      versions: [
        {
          id: 1,
          version: 1,
          config: {
            weights: s.strategy?.weights ?? WEIGHTS,
            buy_rule: `score >= ${s.strategy?.buyScore ?? 70}, confidence >= 0.6, at least 3 factors, safety >= 55, tradeable market, 24h change < 100%`,
            tuned_by: s.strategy ? "self-learning (see Self-learning below)" : "initial weights",
            note: "this version replaces the X factor with trading activity (24h volume / pool liquidity); smart_money counts watched wallets (Helius) that bought in the last 6 hours",
          },
          approved: false,
          created_at: iso(s.createdAt ?? Date.now()),
        },
      ],
      backtesting: "unavailable — no historical pool-state dataset is stored",
    };
  }
  if (p.startsWith("/strategies/")) throw new LocalApiError(404, "strategy not found");

  if (p === "/learning" || p.startsWith("/learning/")) {
    const now = Date.now();
    const learning = ensureLearning(s, now);
    if (p === "/learning" && m === "PATCH") {
      learning.enabled = Boolean((body as Any)?.enabled);
      s.log.unshift({ id: s.nextId++, at: now, kind: "learning", text: `self-learning ${learning.enabled ? "enabled" : "disabled"}` });
      save();
    } else if (p === "/learning/evaluate" && m === "POST") {
      const entry = evaluate(s, now, { force: true });
      if (entry) s.log.unshift({ id: s.nextId++, at: now, kind: "learning", text: `strategy ${entry.kind}: ${entry.notes.join("; ")}` });
      save();
    } else if (p.startsWith("/learning/revert/") && m === "POST") {
      const id = Number(p.split("/").pop());
      if (!revert(s, id, now)) throw new LocalApiError(404, "no such learning change");
      s.log.unshift({ id: s.nextId++, at: now, kind: "learning", text: `owner reverted learning change #${id}` });
      save();
    } else if (p === "/learning/model-gate" && m === "PATCH") {
      const on = Boolean((body as Any)?.enabled);
      s.strategy = { ...(s.strategy ?? {}), modelGate: on };
      s.log.unshift({ id: s.nextId++, at: now, kind: "learning", text: `model gate ${on ? "on: live buys also need the model's approval" : "off"}` });
      save();
    } else if (p !== "/learning" || m !== "GET") {
      throw new LocalApiError(405, "method not allowed");
    }
    const live = sanitize(liveParams(s));
    const modelBook = learning.model
      ? {
          version: learning.model.version,
          started_at: iso(learning.model.startedAt),
          open_positions: learning.model.book.positions.filter((x: Any) => x.status === "open").length,
          stats: bookStats(learning.model.book, now),
        }
      : null;
    return {
      enabled: learning.enabled,
      generation: learning.generation,
      last_evaluated_at: iso(learning.lastEvaluatedAt),
      next_evaluation_at: iso(learning.lastEvaluatedAt + EVALUATE_EVERY_MS),
      rules: {
        window_days: WINDOW_MS / 86400e3,
        min_trades: MIN_TRADES,
        min_age_days: MIN_AGE_MS / 86400e3,
        min_lead: MIN_LEAD,
        fixed: "risk per trade, exposure, daily loss limit, minimum liquidity, safety >= 55, confidence >= 0.6, paper only",
      },
      live,
      variants: learning.variants.map((v: Any) => ({
        id: v.id,
        name: v.name,
        origin: v.origin,
        created_at: iso(v.createdAt),
        params: v.params,
        open_positions: v.book.positions.filter((x: Any) => x.status === "open").length,
        stats: bookStats(v.book, now),
      })),
      factors: factorStats(s, now),
      history: learning.history.map((h: Any) => ({ ...h, at: iso(h.at) })),
      model_gate: Boolean(s.strategy?.modelGate),
      model_book: modelBook,
    };
  }

  if (p === "/logs") {
    const rows = (s.log as Any[]).map((e, i) => ({
      id: e.id ?? i,
      level: e.kind === "risk" ? "warning" : "info",
      event_type: e.kind,
      message: e.text,
      created_at: iso(e.at),
    }));
    return { ...page(rows, url, `activity ${where}`, "no activity yet"), status: "ok" };
  }
  if (p === "/providers/status") return { items: providerRows(ctx), status: "ok", detail: `${ctx.mode} providers` };
  const fetchMatch = p.match(/^\/providers\/([a-z_]+)\/fetch$/);
  if (fetchMatch && m === "POST") {
    if (!["dexscreener", "jupiter", "jupiter_audit", "helius"].includes(fetchMatch[1])) throw new LocalApiError(503, SERVER_ONLY);
    if (fetchMatch[1] === "helius") pollWalletsSoon();
    await runNow();
    return { ok: true };
  }

  if (p === "/wallets") {
    const events = (s.walletTracking?.events ?? []) as Any[];
    const cursors = (s.walletTracking?.cursors ?? {}) as Record<string, Any>;
    const rows = ((s.watchlist ?? []) as string[]).map((address) => {
      const mine = events.filter((e) => e.wallet === address);
      return {
        address,
        chain: "solana",
        classification: "watched",
        metrics: null,
        buys: mine.filter((e) => e.side === "buy").length,
        sells: mine.filter((e) => e.side === "sell").length,
        last_trade_at: iso(mine[0]?.at),
        polled_at: iso(cursors[address]?.polledAt || undefined),
        error: cursors[address]?.error ?? null,
      };
    });
    const detail = readKey() ? "no wallet in the watchlist" : "add your Helius API key and wallets in Settings";
    return { ...page(rows, url, "watched wallets", detail), transactions: events.length };
  }
  if (p === "/wallets/activity") {
    const now = Date.now();
    const symbols = new Map(((s.lastTokens ?? []) as Any[]).map((t) => [t.mint, t.symbol]));
    const rows = ((s.walletTracking?.events ?? []) as Any[]).map((e, i) => ({
      id: i,
      wallet: e.wallet,
      mint: e.mint,
      symbol: symbols.get(e.mint) ?? null,
      side: e.side,
      amount: str(e.amount),
      signature: e.signature,
      at: iso(e.at),
    }));
    const summary = smartMoney(s.walletTracking?.events ?? [], now);
    const hot = Object.entries(summary)
      .filter(([, r]) => (r as Any).buyers > 0)
      .map(([mint, r]) => ({ mint, symbol: symbols.get(mint) ?? null, ...(r as Any), last_buy_at: iso((r as Any).lastBuyAt) }))
      .sort((a, b) => b.buyers - a.buyers || String(b.last_buy_at).localeCompare(String(a.last_buy_at)));
    return {
      ...page(rows, url, "buys and sells of watched wallets", readKey() ? "no trade by a watched wallet yet" : "no Helius API key yet"),
      hot,
      window_hours: SMART_WINDOW_MS / 3600_000,
      helius: s.providers?.helius?.status ?? (readKey() ? "key saved; first poll on the next cycle" : "no key"),
    };
  }
  if (p === "/settings/watchlist") {
    if (m === "GET") return { wallets: s.watchlist ?? [], from_environment: [] };
    if (m === "PUT") {
      const wallets = [...new Set((((body as Any)?.wallets ?? []) as unknown[]).map((w) => String(w).trim()).filter(Boolean))];
      const bad = wallets.filter((w) => !isAddress(w));
      if (bad.length) throw new LocalApiError(422, `not a Solana address: ${bad.slice(0, 3).join(", ")}`);
      if (wallets.length > MAX_WALLETS) throw new LocalApiError(422, `at most ${MAX_WALLETS} wallets`);
      s.watchlist = wallets;
      s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: `watchlist set to ${wallets.length} wallet(s)` });
      pollWalletsSoon();
      save();
      void runNow();
      return { wallets, from_environment: [] };
    }
  }
  if (p === "/social/feed" || p === "/social/calls") return page([], url, "", `X data ${SERVER_ONLY} and X_BEARER_TOKEN`);
  if (p === "/social/accounts") {
    if (m === "GET") return { items: [], status: "unavailable", detail: "no account", credentials: `X monitoring ${SERVER_ONLY}` };
    throw new LocalApiError(501, `X monitoring ${SERVER_ONLY}`);
  }
  if (p.startsWith("/social/accounts/")) throw new LocalApiError(501, `X monitoring ${SERVER_ONLY}`);
  if (p === "/retention") return { status: "ok", detail: `${ctx.mode} mode keeps recent history only` };

  throw new LocalApiError(404, `not available in ${ctx.mode} mode: ${p}`);
}
