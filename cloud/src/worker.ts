// ATLAS MEME AI on Cloudflare Workers. The Worker serves the dashboard (static
// assets) and forwards /api/v1 to one Durable Object, which keeps the paper
// account and runs the engine every minute with an alarm. Everyone can read;
// only the owner (ATLAS_ADMIN_PASSWORD) can change anything. Paper only: there
// is no signer and no transaction submission anywhere in this code.

import { DurableObject } from "cloudflare:workers";

import { type ApiContext, LocalApiError, handleApi } from "../../frontend/lib/local/api-core";
import { cycleOnce, pollWalletsSoon } from "../../frontend/lib/local/cycle";
import { FEATURES, newDataset, takeDone } from "../../frontend/lib/local/dataset.js";
import { jupiterPrices } from "../../frontend/lib/local/data.js";
import { newState, runExits } from "../../frontend/lib/local/engine.js";
import { modelInfo, validateModel } from "../../frontend/lib/local/model.js";
import { ingestWebhook, testKey } from "../../frontend/lib/local/wallets.js";
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  SESSION_DAYS,
  cookie,
  passwordMatches,
  randomToken,
  readCookie,
  signSession,
  verifySession,
} from "./auth";
import { serveAsset } from "./assets";
import { count, heliusNearCap, newUsage, rollover } from "../../frontend/lib/local/usage.js";
import { type WebhookRecord, createWebhook, deleteWebhook, updateWebhook } from "./helius-webhook";

export interface Env {
  ENGINE: DurableObjectNamespace<AtlasEngine>;
  ATLAS_ADMIN_PASSWORD?: string;
  HELIUS_API_KEY?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const CYCLE_MS = 60_000;
/** Open positions are re-priced (Jupiter) and checked for exits this often between full passes. */
const EXIT_TICK_MS = 15_000;
/** At most 20 Helius requests a minute: under the free plan's 50 outgoing requests per invocation (the market pass uses about 8) and about 0.9M Helius credits a month at most. */
const WALLET_REQUEST_BUDGET = 20;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60_000;
const STATE_PREFIX = "s:";
const OWNER_ONLY = "Sign in as the owner to change this.";
/** Helius key set from Settings; outside the state prefix, so never exported. */
const HELIUS_KEY = "secret:helius";
/** Helius webhook ID and its auth secret; outside the state prefix, so never exported. */
const WEBHOOK_KEY = "secret:webhook";
/** A watched-wallet buy pulls the next pass forward, but never closer than this to the last one. */
const HOOK_MIN_GAP_MS = 15_000;
const HOOK_MAX_BYTES = 4_000_000;
/** ML dataset: samples still being followed, the chunk index, and finished samples per UTC hour. */
const ML_PENDING = "ml:pending";
const ML_INDEX = "ml:index";
const ML_CHUNK = "ml:chunk:";
const ML_KEEP_DAYS = 120;
const ML_MODEL = "ml:model";
const ML_MODEL_MAX_BYTES = 1_800_000;

const SECURITY_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(body: unknown, status = 200, extra: Record<string, string | string[]> = {}): Response {
  const headers = new Headers(SECURITY_HEADERS);
  for (const [key, value] of Object.entries(extra)) {
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export class AtlasEngine extends DurableObject<Env> {
  private state: Any | null = null;
  private busy = false;
  private heliusKey: string | null | undefined;
  private dataset: Any | null = null;
  private chunk: { key: string; rows: Any[] } | null = null;
  private model: Any | null | undefined;
  private fullPassDue = false;
  /** JSON of each state field as last written, so a pass writes only the fields that changed. */
  private written: Map<string, string> | null = null;

  /** Free-plan usage meter (lives in the state, so it survives restarts). */
  private usage(s: Any): Any {
    s.usage ??= newUsage();
    return rollover(s.usage);
  }

  private wrote(rows: number): void {
    if (this.state && rows > 0) count(this.usage(this.state), "rowsWritten", rows);
  }

  /** Between full passes: fresh Jupiter prices for open positions, stop loss and take profit only. */
  private async fastExits(): Promise<void> {
    if (this.busy) return;
    const s = await this.load();
    if (s.status === "stopped") return;
    const open = (s.positions as Any[]).filter((p) => p.status === "open");
    if (!open.length) return;
    this.busy = true;
    try {
      const prices = (await jupiterPrices(open.map((p) => p.mint))) as Record<string, number>;
      const rows = s.marketCache?.rows ?? {};
      const now = Date.now();
      const exits = runExits(
        s,
        (mint: string) => ({ priceUsd: prices[mint] ?? null, liquidityUsd: rows[mint]?.liquidityUsd ?? null, ageSeconds: prices[mint] ? 0 : null }),
        now,
        { quiet: true, path: true },
      );
      // Storage is written only when something was sold (the full pass saves marks every minute).
      if (exits.some((e: Any) => e.action !== "deferred" && e.action !== "rejected")) {
        this.fullPassDue = true; // re-score right after an exit
        await this.persist();
      }
    } catch {
      // the next full pass reports provider problems
    } finally {
      this.busy = false;
    }
  }

  private async loadModel(): Promise<Any | null> {
    if (this.model === undefined) this.model = (await this.ctx.storage.get<Any>(ML_MODEL)) ?? null;
    return this.model;
  }

  /** GET is public (model summary, no trees); PUT and DELETE are owner only. */
  private async modelRoute(request: Request, method: string, s: Any): Promise<Response> {
    if (method === "PUT") {
      const text = await request.text();
      if (text.length > ML_MODEL_MAX_BYTES) return json({ detail: "Model too large (limit 1.8 MB)." }, 413);
      let model: Any;
      try {
        model = JSON.parse(text);
        validateModel(model);
      } catch (error) {
        return json({ detail: `Not a valid model: ${error instanceof Error ? error.message : "parse error"}` }, 422);
      }
      await this.ctx.storage.put(ML_MODEL, model);
      this.model = model;
      s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "learning", text: `prediction model ${model.version ?? ""} installed (${model.trees.length} trees)` });
      await this.persist();
    } else if (method === "DELETE") {
      await this.ctx.storage.delete(ML_MODEL);
      this.model = null;
      if (s.strategy?.modelGate) s.strategy.modelGate = false;
      s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "learning", text: "prediction model removed" });
      await this.persist();
    } else if (method !== "GET") return json({ detail: "Method not allowed." }, 405);
    return json({ model: modelInfo(await this.loadModel()), gate: Boolean(s.strategy?.modelGate) });
  }

  private async loadDataset(): Promise<Any> {
    this.dataset ??= (await this.ctx.storage.get<Any>(ML_PENDING)) ?? newDataset();
    return this.dataset;
  }

  /** Appends finished samples to this hour's chunk and saves the dataset. */
  private async saveDataset(): Promise<void> {
    const ds = this.dataset;
    if (!ds) return;
    const rows = takeDone(ds);
    if (rows.length) {
      const key = ML_CHUNK + new Date().toISOString().slice(0, 13);
      if (this.chunk?.key !== key) this.chunk = { key, rows: (await this.ctx.storage.get<Any[]>(key)) ?? [] };
      this.chunk.rows.push(...rows);
      const index = (await this.ctx.storage.get<Record<string, number>>(ML_INDEX)) ?? {};
      index[key] = this.chunk.rows.length;
      const cutoff = ML_CHUNK + new Date(Date.now() - ML_KEEP_DAYS * 86400e3).toISOString().slice(0, 13);
      const old = Object.keys(index).filter((k) => k < cutoff);
      for (const k of old) delete index[k];
      if (old.length) await this.ctx.storage.delete(old);
      await this.ctx.storage.put({ [key]: this.chunk.rows, [ML_INDEX]: index });
      this.wrote(2 + old.length);
    }
    await this.ctx.storage.put(ML_PENDING, ds);
    this.wrote(1);
  }

  private async datasetResponse(url: URL): Promise<Response> {
    const chunk = url.searchParams.get("chunk");
    if (chunk) {
      if (!/^ml:chunk:\d{4}-\d{2}-\d{2}T\d{2}$/.test(chunk)) return json({ detail: "Unknown chunk." }, 404);
      const rows = (await this.ctx.storage.get<Any[]>(chunk)) ?? [];
      return new Response(rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""), {
        headers: { ...SECURITY_HEADERS, "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    const ds = await this.loadDataset();
    const index = (await this.ctx.storage.get<Record<string, number>>(ML_INDEX)) ?? {};
    const chunks = Object.entries(index).sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => ({ key, count }));
    return json({
      features: FEATURES,
      label: "y = 1 when the price rose 20% before it fell 15% within 60 minutes of the sample",
      stats: ds.stats,
      pending: ds.pending.length,
      labeled_total: chunks.reduce((a, c) => a + c.count, 0),
      last_error: ds.lastError ?? null,
      chunks,
    });
  }

  private async helius(): Promise<string> {
    if (this.env.HELIUS_API_KEY) return this.env.HELIUS_API_KEY;
    if (this.heliusKey === undefined) this.heliusKey = (await this.ctx.storage.get<string>(HELIUS_KEY)) ?? null;
    return this.heliusKey ?? "";
  }

  private async load(): Promise<Any> {
    if (this.state) return this.state;
    const stored = await this.ctx.storage.list<unknown>({ prefix: STATE_PREFIX });
    this.written = new Map([...stored].map(([key, value]) => [key, JSON.stringify(value)]));
    if (stored.size) {
      const s: Any = {};
      for (const [key, value] of stored) s[key.slice(STATE_PREFIX.length)] = value;
      s.config = { ...newState().config, ...s.config };
      this.state = s;
    } else {
      const s: Any = newState();
      s.status = "running"; // a fresh account trades on paper right away
      this.state = s;
    }
    count(this.usage(this.state), "rowsRead", stored.size);
    return this.state;
  }

  /** Each top-level field is its own storage value (the per-value limit is 2 MB). */
  private async persist(): Promise<void> {
    const s = this.state;
    if (!s) return;
    if (Array.isArray(s.equityHistory) && s.equityHistory.length > 2000) {
      s.equityHistory = s.equityHistory.filter((_: unknown, i: number) => i % 2 === 0);
    }
    // Free plan: 100k rows written a day. Unchanged fields are not written again.
    const written = (this.written ??= new Map());
    const changed: Record<string, unknown> = {};
    const seen = new Set<string>();
    const usage = this.usage(s);
    for (const [key, value] of Object.entries(s)) {
      const k = STATE_PREFIX + key;
      seen.add(k);
      if (key === "usage") continue; // written last, with this write counted in
      const text = JSON.stringify(value);
      if (written.get(k) !== text) {
        changed[k] = value;
        written.set(k, text);
      }
    }
    const stale = [...written.keys()].filter((key) => !seen.has(key));
    if (stale.length) {
      await this.ctx.storage.delete(stale);
      for (const key of stale) written.delete(key);
    }
    const keys = Object.keys(changed);
    count(usage, "rowsWritten", keys.length + stale.length + 1);
    changed[STATE_PREFIX + "usage"] = usage;
    written.set(STATE_PREFIX + "usage", JSON.stringify(usage));
    keys.push(STATE_PREFIX + "usage");
    for (let i = 0; i < keys.length; i += 100) {
      await this.ctx.storage.put(Object.fromEntries(keys.slice(i, i + 100).map((k) => [k, changed[k]])));
    }
  }

  private async ensureAlarm(delayMs = 1000): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > Date.now() + delayMs + CYCLE_MS) {
      await this.ctx.storage.setAlarm(Date.now() + delayMs);
      this.wrote(1);
    }
  }

  async alarm(): Promise<void> {
    // Arm the next tick first, so a failed pass never stops the engine.
    await this.ctx.storage.setAlarm(Date.now() + EXIT_TICK_MS);
    const s = await this.load();
    const usage = this.usage(s);
    count(usage, "doRequests");
    count(usage, "alarms");
    count(usage, "rowsWritten"); // the alarm itself
    const sinceFull = Date.now() - (s._runner?.lastRunAt ?? 0);
    if (this.fullPassDue || sinceFull >= CYCLE_MS - 2000) {
      this.fullPassDue = false;
      await this.runCycle();
    } else await this.fastExits();
  }

  private async runCycle(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const s = await this.load();
    s._runner ??= { lastRunAt: null, lastError: null };
    try {
      await cycleOnce(s, {
        heliusKey: await this.helius(),
        walletRequestBudget: WALLET_REQUEST_BUDGET,
        missingKeyDetail: "add a Helius API key in Settings",
        dataset: await this.loadDataset(),
        model: await this.loadModel(),
        usage: this.usage(s),
      });
      await this.budgetWebhook(s);
      s._runner.lastError = null;
    } catch (error) {
      s._runner.lastError = error instanceof Error ? error.message : "cycle failed";
    } finally {
      s._runner.lastRunAt = Date.now();
      this.busy = false;
      await this.persist();
      await this.saveDataset().catch(() => undefined);
    }
  }

  private context(s: Any, heliusConfigured: boolean): ApiContext {
    return {
      mode: "cloud",
      state: s,
      save: () => undefined, // persisted after every changing request
      runNow: () => {
        this.fullPassDue = true;
        return this.ensureAlarm(500);
      },
      pollWalletsSoon: () => pollWalletsSoon(s),
      runnerStatus: () => ({ busy: this.busy, lastRunAt: s._runner?.lastRunAt ?? null, lastError: s._runner?.lastError ?? null }),
      heliusConfigured,
      heliusKey: () => this.helius(),
      emit: () => undefined,
    };
  }

  private async webhookRecord(): Promise<WebhookRecord | null> {
    return (await this.ctx.storage.get<WebhookRecord>(WEBHOOK_KEY)) ?? null;
  }

  private webhookStatus(s: Any) {
    const hook = s.walletTracking?.webhook ?? {};
    return {
      active: Boolean(hook.active),
      enabled_at: hook.enabledAt ?? null,
      last_delivery_at: hook.lastDeliveryAt ?? null,
      deliveries: hook.deliveries ?? 0,
      transactions: hook.transactions ?? 0,
      events: hook.events ?? 0,
      last_error: hook.lastError ?? null,
    };
  }

  /** One Helius delivery: record the wallet trades and, after a buy, run the next pass soon. */
  private async receiveWebhook(request: Request): Promise<Response> {
    const record = await this.webhookRecord();
    if (!record || !(await passwordMatches(record.auth, request.headers.get("authorization") ?? ""))) {
      return json({ detail: "Unknown webhook." }, 401);
    }
    if (Number(request.headers.get("content-length") ?? 0) > HOOK_MAX_BYTES) return json({ detail: "Too large." }, 413);
    const payload = await request.json().catch(() => null);
    if (!payload) return json({ detail: "Expected JSON." }, 400);
    const s = await this.load();
    const tracking = (s.walletTracking ??= {});
    if (tracking.webhook && !tracking.webhook.origin) tracking.webhook.origin = new URL(request.url).origin;
    const result = ingestWebhook(tracking, payload, s.watchlist ?? [], Date.now());
    const usage = this.usage(s);
    count(usage, "webhooks");
    count(usage, "heliusCredits", Math.max(1, result.transactions)); // Helius bills each delivered event
    // Only the wallet data changed; writing one value keeps storage writes low.
    await this.ctx.storage.put(STATE_PREFIX + "walletTracking", tracking);
    this.written?.set(STATE_PREFIX + "walletTracking", JSON.stringify(tracking));
    this.wrote(1);
    if (result.buys > 0) {
      this.fullPassDue = true;
      const target = Math.max(Date.now() + 2000, (s._runner?.lastRunAt ?? 0) + HOOK_MIN_GAP_MS);
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > target) {
        await this.ctx.storage.setAlarm(target);
        this.wrote(1);
      }
    }
    return json({ ok: true, ...result });
  }

  /** Points the webhook at the current watchlist; errors are recorded, not thrown. */
  private async syncWebhook(s: Any): Promise<void> {
    const record = await this.webhookRecord();
    const key = await this.helius();
    if (!record || !key) return;
    const hook = (s.walletTracking ??= {}).webhook ?? {};
    try {
      await updateWebhook(key, record, s.watchlist ?? []);
      hook.lastError = null;
    } catch (error) {
      hook.lastError = error instanceof Error ? error.message : "webhook update failed";
    }
  }

  private async enableWebhook(s: Any, origin: string): Promise<void> {
    const key = await this.helius();
    if (!key) throw new LocalApiError(422, "Save a Helius API key first.");
    if (!(s.watchlist ?? []).length) throw new LocalApiError(422, "Add wallets to the watchlist first.");
    const old = await this.webhookRecord();
    if (old) await deleteWebhook(key, old).catch(() => undefined);
    let record: WebhookRecord;
    try {
      record = await createWebhook(key, `${origin}/api/v1/hooks/helius`, `Bearer ${randomToken()}`, s.watchlist);
    } catch (error) {
      throw new LocalApiError(502, `Helius webhook not created: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    await this.ctx.storage.put(WEBHOOK_KEY, record);
    const tracking = (s.walletTracking ??= {});
    tracking.webhook = { active: true, enabledAt: Date.now(), origin, deliveries: 0, transactions: 0, events: 0, lastDeliveryAt: null, lastError: null };
    s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: `instant wallet alerts on (Helius webhook, ${s.watchlist.length} wallets)` });
  }

  private async disableWebhook(s: Any, key: string): Promise<void> {
    const record = await this.webhookRecord();
    if (record && key) await deleteWebhook(key, record).catch(() => undefined);
    await this.ctx.storage.delete(WEBHOOK_KEY);
    const tracking = (s.walletTracking ??= {});
    if (tracking.webhook?.active) {
      tracking.webhook = { ...tracking.webhook, active: false };
      s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: "instant wallet alerts off" });
    }
  }

  /**
   * Free plan guard: near the monthly Helius cap the webhook is removed (each
   * delivery costs credits) and wallets fall back to paced polling. It comes
   * back by itself in the next month.
   */
  private async budgetWebhook(s: Any): Promise<void> {
    const tracking = (s.walletTracking ??= {});
    const usage = this.usage(s);
    const hook = tracking.webhook;
    if (hook?.active && heliusNearCap(usage)) {
      await this.disableWebhook(s, await this.helius());
      tracking.webhook = { ...tracking.webhook, pausedForMonth: usage.month };
      s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: "instant wallet alerts paused: 95% of this month's Helius credits used; polling continues at a slower pace" });
    } else if (hook && !hook.active && hook.pausedForMonth && hook.pausedForMonth !== usage.month && (s.watchlist ?? []).length) {
      const origin = hook.origin;
      if (!origin) return;
      try {
        await this.enableWebhook(s, origin);
        count(usage, "heliusCredits", 100);
      } catch (error) {
        tracking.webhook = { ...hook, lastError: error instanceof Error ? error.message : "webhook not re-created" };
      }
    }
  }

  private async loginAllowed(now: number): Promise<{ ok: boolean; record: { failures: number; lockedUntil: number } }> {
    const record = (await this.ctx.storage.get<{ failures: number; lockedUntil: number }>("auth:login")) ?? { failures: 0, lockedUntil: 0 };
    return { ok: record.lockedUntil <= now, record };
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureAlarm();
    const url = new URL(request.url);
    const usage = this.usage(await this.load());
    count(usage, "doRequests");
    if (url.pathname.startsWith("/api/")) count(usage, "apiRequests");
    if (url.pathname === "/internal/ensure") return json({ ok: true });
    if (url.pathname === "/health") {
      const s = await this.load();
      const age = s._runner?.lastRunAt ? Math.round((Date.now() - s._runner.lastRunAt) / 1000) : null;
      return json({ status: age !== null && age < 180 ? "ok" : "stale", execution_mode: "paper", last_cycle_age_seconds: age });
    }

    const method = request.method.toUpperCase();
    const p = url.pathname.replace(/^\/api\/v1/, "");
    // Helius posts here with the secret auth header; no cookie or CSRF token.
    if (p === "/hooks/helius" && method === "POST") return this.receiveWebhook(request);
    if (p === "/ml/dataset" && method === "GET") return this.datasetResponse(url);
    const password = this.env.ATLAS_ADMIN_PASSWORD;
    const owner = await verifySession(password, readCookie(request, SESSION_COOKIE));
    const csrfCookie = readCookie(request, CSRF_COOKIE);

    if (p === "/auth/csrf") {
      const token = csrfCookie ?? randomToken();
      return json({ csrf_token: token }, 200, { "set-cookie": cookie(CSRF_COOKIE, token, SESSION_DAYS * 86400) });
    }
    if (p === "/auth/session") {
      return json({ authenticated: true, owner, username: owner ? "owner" : "viewer", owner_configured: Boolean(password) });
    }

    const changing = method !== "GET" && method !== "HEAD";
    if (changing) {
      const header = request.headers.get("x-csrf-token");
      if (!csrfCookie || header !== csrfCookie) return json({ detail: "Missing or invalid CSRF token. Reload the page." }, 403);
    }

    if (p === "/auth/login" && method === "POST") {
      if (!password) return json({ detail: "Owner sign-in is not set up: add the ATLAS_ADMIN_PASSWORD GitHub secret and redeploy." }, 503);
      const now = Date.now();
      const gate = await this.loginAllowed(now);
      if (!gate.ok) return json({ detail: "Too many failed sign-ins. Try again in 15 minutes." }, 429);
      const body = (await request.json().catch(() => ({}))) as { password?: unknown };
      if (!(await passwordMatches(password, String(body.password ?? "")))) {
        const failures = gate.record.lockedUntil && gate.record.lockedUntil <= now ? 1 : gate.record.failures + 1;
        await this.ctx.storage.put("auth:login", { failures, lockedUntil: failures >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_MS : 0 });
        return json({ detail: "Wrong password." }, 401);
      }
      await this.ctx.storage.put("auth:login", { failures: 0, lockedUntil: 0 });
      const token = await signSession(password, now);
      return json({ authenticated: true, owner: true, username: "owner" }, 200, {
        "set-cookie": cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400),
      });
    }
    if (p === "/auth/logout" && method === "POST") {
      return json({ authenticated: true, owner: false, username: "viewer" }, 200, { "set-cookie": cookie(SESSION_COOKIE, "", 0) });
    }

    // Reads are public; every change needs the owner session.
    if (changing && !owner) return json({ detail: OWNER_ONLY }, 403);

    const s = await this.load();
    if (p === "/cloud/export" && method === "GET") {
      if (!owner) return json({ detail: OWNER_ONLY }, 403);
      return json(s, 200, { "content-disposition": `attachment; filename="atlas-cloud-${new Date().toISOString().slice(0, 10)}.json"` });
    }
    if (p === "/cloud/import" && method === "POST") {
      const backup = (await request.json().catch(() => null)) as Any;
      if (backup?.version !== 2 || !Array.isArray(backup.positions) || !Array.isArray(backup.trades)) {
        return json({ detail: "This is not an ATLAS account backup." }, 422);
      }
      delete backup.walletTracking?.key;
      backup.log = [{ id: backup.nextId ?? 1, at: Date.now(), kind: "settings", text: "account restored from a backup" }, ...(backup.log ?? [])];
      backup.nextId = (backup.nextId ?? 1) + 1;
      backup._runner = s._runner;
      if (backup.walletTracking) backup.walletTracking.webhook = s.walletTracking?.webhook;
      this.state = backup;
      await this.persist();
      await this.ensureAlarm(500);
      return json({ ok: true, positions: backup.positions.length, trades: backup.trades.length });
    }

    if (p === "/settings/helius") {
      if (method === "GET") {
        const source = this.env.HELIUS_API_KEY ? "secret" : (await this.helius()) ? "settings" : null;
        return json({ configured: Boolean(source), source, webhook: this.webhookStatus(s) });
      }
      if (method === "PUT") {
        const key = String(((await request.json().catch(() => ({}))) as Any)?.api_key ?? "").trim();
        if (!/^[A-Za-z0-9-]{16,80}$/.test(key)) return json({ detail: "That does not look like a Helius API key." }, 422);
        let slot: number;
        try {
          slot = await testKey(key);
        } catch (error) {
          return json({ detail: `Not saved: ${error instanceof Error ? error.message : "Helius test failed"}` }, 422);
        }
        const hadWebhook = Boolean(await this.webhookRecord());
        if (hadWebhook) await this.disableWebhook(s, await this.helius());
        await this.ctx.storage.put(HELIUS_KEY, key);
        this.heliusKey = key;
        if (hadWebhook) await this.enableWebhook(s, url.origin).catch(() => undefined);
        pollWalletsSoon(s);
        s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: "Helius API key saved" });
        await this.persist();
        await this.ensureAlarm(500);
        return json({ configured: true, source: "settings", slot });
      }
      if (method === "DELETE") {
        await this.disableWebhook(s, await this.helius());
        await this.ctx.storage.delete(HELIUS_KEY);
        this.heliusKey = null;
        s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "settings", text: "Helius API key removed" });
        await this.persist();
        return json({ configured: Boolean(this.env.HELIUS_API_KEY), source: this.env.HELIUS_API_KEY ? "secret" : null });
      }
    }

    if (p === "/settings/helius/webhook") {
      try {
        if (method === "PUT") await this.enableWebhook(s, url.origin);
        else if (method === "DELETE") await this.disableWebhook(s, await this.helius());
        else if (method !== "GET") return json({ detail: "Method not allowed." }, 405);
      } catch (error) {
        if (error instanceof LocalApiError) return json({ detail: error.message }, error.status);
        throw error;
      }
      if (changing) await this.persist();
      return json(this.webhookStatus(s));
    }

    if (p === "/ml/model") return this.modelRoute(request, method, s);

    try {
      const result = await handleApi(this.context(s, Boolean(await this.helius())), method, url.pathname + url.search, changing ? await request.json().catch(() => undefined) : undefined);
      if (changing && p === "/settings/watchlist") await this.syncWebhook(s);
      if (changing) await this.persist();
      return json(result);
    } catch (error) {
      if (error instanceof LocalApiError) return json({ detail: error.message }, error.status);
      return json({ detail: "Internal error." }, 500);
    }
  }
}

function engine(env: Env) {
  return env.ENGINE.get(env.ENGINE.idFromName("main"));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin && request.method !== "GET") return json({ detail: "Cross-origin request refused." }, 403);
      return engine(env).fetch(request);
    }
    return serveAsset(request);
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await engine(env).fetch("https://engine/internal/ensure");
  },
} satisfies ExportedHandler<Env>;
