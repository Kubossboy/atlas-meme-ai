"use client";

// Browser mode runner: keeps the paper account in localStorage and runs one
// engine cycle per minute while a dashboard tab is open. After each cycle it
// dispatches the same `atlas:<channel>` events the WebSocket would, so pages
// refresh exactly as they do against the real backend.

import { fetchMarket } from "./data.js";
import { DEFAULTS, newState, runCycle } from "./engine.js";

export type EngineState = ReturnType<typeof newState> & Record<string, unknown>;

const STORAGE_KEY = "atlas-browser-v2";
const CYCLE_MS = 60_000;

let state: EngineState | null = null;
let started = false;
let busy = false;
let lastRunAt: number | null = null;
let lastError: string | null = null;

function emit(...channels: string[]) {
  for (const channel of channels) window.dispatchEvent(new CustomEvent(`atlas:${channel}`));
}

export function getState(): EngineState {
  if (state) return state;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === 2) {
        parsed.config = { ...DEFAULTS, ...parsed.config };
        state = parsed as EngineState;
        return state;
      }
    }
  } catch {
    // blocked or corrupt storage: start fresh in memory
  }
  state = newState() as EngineState;
  state.status = "running"; // a fresh browser account starts trading on paper right away
  return state;
}

export function replaceState(next: EngineState) {
  state = next;
  save();
}

export function save() {
  if (!state) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    lastError = "browser storage is blocked; the account will not survive a reload";
  }
}

export function runnerStatus() {
  return { busy, lastRunAt, lastError };
}

export async function runNow(): Promise<void> {
  if (busy) return;
  busy = true;
  const s = getState();
  try {
    const keep = (s.positions as { status: string; mint: string }[]).filter((p) => p.status === "open").map((p) => p.mint);
    const market = await fetchMarket(keep, s.authorities as Record<string, unknown>);
    const checkedAt = Date.now();
    s.providers = Object.fromEntries(
      Object.entries(market.providers as unknown as Record<string, string>).map(([id, value]) => [id, { status: value, checkedAt }]),
    );
    runCycle(s, market, Date.now());
    lastError = null;
    save();
    emit("tokens", "signals", "paper_trades", "portfolio");
  } catch (error) {
    lastError = error instanceof Error ? error.message : "cycle failed";
  } finally {
    busy = false;
    lastRunAt = Date.now();
  }
}

/** Start the per-minute loop once per tab. */
export function startRunner() {
  if (started || typeof window === "undefined") return;
  started = true;
  getState();
  void runNow();
  window.setInterval(() => {
    if (!lastRunAt || Date.now() - lastRunAt >= CYCLE_MS - 1000) void runNow();
  }, 15_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && (!lastRunAt || Date.now() - lastRunAt >= CYCLE_MS)) void runNow();
  });
}
