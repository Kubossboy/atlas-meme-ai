"use client";

// Browser mode API: the shared /api/v1 routes (api-core.ts) over the account
// kept in this browser's localStorage. Nothing here can sign or submit a
// transaction.

import { type ApiContext, LocalApiError, handleApi } from "./api-core";
import { getState, pollWalletsSoon, replaceState, runNow, runnerStatus, save } from "./runner";
import { readKey } from "./wallets.js";

export { LocalApiError };

function context(): ApiContext {
  return {
    mode: "browser",
    state: getState(),
    save,
    runNow,
    pollWalletsSoon,
    runnerStatus,
    heliusConfigured: Boolean(readKey()),
    heliusKey: () => readKey(),
    emit: (...channels) => {
      for (const c of channels) window.dispatchEvent(new CustomEvent(`atlas:${c}`));
    },
  };
}

export async function localApi(method: string, path: string, body: unknown): Promise<unknown> {
  const p = new URL(path, "http://browser.local").pathname.replace(/^\/api\/v1/, "");
  // the account lives in this browser, so there is nothing to sign in to
  if (p === "/auth/session") return { authenticated: true, owner: true, username: "this browser" };
  if (p === "/auth/csrf") return { csrf_token: "browser" };
  if (p === "/auth/logout" || p === "/auth/login") return { authenticated: true, owner: true, username: "this browser" };
  return handleApi(context(), method, path, body);
}

/** Reset the browser account (typed confirmation happens in the UI). */
export function resetBrowserAccount() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = getState() as any;
  const fresh = { ...s, cash: s.config.startingCapital, startingCapital: s.config.startingCapital };
  Object.assign(fresh, {
    positions: [],
    trades: [],
    orders: [],
    riskEvents: [],
    log: [],
    handled: {},
    equityHistory: [],
    dayStart: null,
    createdAt: null,
  });
  replaceState(fresh);
}
