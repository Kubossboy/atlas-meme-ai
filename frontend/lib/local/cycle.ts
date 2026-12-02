// One engine pass, shared by browser mode (runner.ts) and the Cloudflare
// Worker (cloud/): poll watched wallets through Helius, fetch the market,
// score, and run the paper cycle. Paper only: nothing here signs or sends.

import { fetchMarket, jupiterPrices } from "./data.js";
import { recordSamples, unpricedMints, updateLabels } from "./dataset.js";
import { runCycle } from "./engine.js";
import { learningStep } from "./learning.js";
import { count, heliusPassBudget } from "./usage.js";
import { BACKUP_POLL_MS, POLL_MS, pollWallets, smartMoney, webhookHealthy } from "./wallets.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export type CycleOptions = {
  heliusKey: string;
  /** Most Helius requests in one pass (Cloudflare caps subrequests per invocation). */
  walletRequestBudget?: number;
  /** Message shown when there is no Helius key. */
  missingKeyDetail?: string;
  /** ML dataset (dataset.js) to record samples and labels into; cloud mode only. */
  dataset?: Any;
  /** Trained model (model.js); scores signals and trades its own shadow book. */
  model?: Any;
  /** Free-plan usage meter (usage.js); paces Helius credits over the month. */
  usage?: Any;
};

export async function cycleOnce(s: Any, options: CycleOptions): Promise<void> {
  // Watched wallets first, so tokens they just bought get priced and scored.
  const tracking = (s.walletTracking ??= {});
  const watchlist: string[] = s.watchlist ?? [];
  let walletError: string | null = null;
  // With a working webhook, wallet buys arrive within seconds; polling is a slow backstop.
  const instant = webhookHealthy(tracking, Date.now());
  const maxRequests = options.usage ? heliusPassBudget(options.usage, Date.now(), options.walletRequestBudget ?? 20) : options.walletRequestBudget;
  try {
    const polled = await pollWallets(options.heliusKey, tracking, watchlist, Date.now(), {
      maxRequests,
      missingKeyDetail: options.missingKeyDetail,
      pollMs: instant ? BACKUP_POLL_MS : POLL_MS,
    });
    if (options.usage && polled.requests) count(options.usage, "heliusCredits", polled.requests);
  } catch (error) {
    walletError = error instanceof Error ? error.message : "wallet poll failed";
  }
  const smart = smartMoney(tracking.events ?? [], Date.now());
  const smartMints = Object.entries(smart)
    .filter(([, row]) => (row as Any).buyers > 0)
    .sort(([, a], [, b]) => ((b as Any).lastBuyAt ?? 0) - ((a as Any).lastBuyAt ?? 0))
    .slice(0, 15)
    .map(([mint]) => mint);
  const open = (s.positions as Any[]).filter((p) => p.status === "open").map((p) => p.mint);
  const market = await fetchMarket([...open, ...smartMints], s.authorities, 20, (s.marketCache ??= {}));
  const checkedAt = Date.now();
  s.providers = Object.fromEntries(
    Object.entries(market.providers as unknown as Record<string, string>).map(([id, value]) => [id, { status: value, checkedAt }]),
  );
  const walletStatus = walletError ? `unavailable: ${walletError}` : (tracking.status ?? "not checked yet");
  const hook = tracking.webhook;
  const hookNote = hook?.active
    ? instant
      ? `; instant via webhook, last delivery ${Math.round((checkedAt - hook.lastDeliveryAt) / 1000)} s ago`
      : "; webhook on, no delivery yet (polling every 3 min)"
    : "";
  s.providers.helius = { status: walletStatus + (walletStatus.startsWith("live") ? hookNote : ""), checkedAt };
  const snapshot = { ...market, smartMoney: smart, model: options.model ?? null };
  runCycle(s, snapshot, Date.now());
  // Shadow strategies trade the same snapshot; once a day the best one may tune the live strategy.
  const learned = learningStep(s, snapshot, Date.now());
  if (learned) {
    s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "learning", text: `strategy ${learned.kind}: ${learned.notes.join("; ")}` });
  }
  if (options.dataset) await collectDataset(options.dataset, s, snapshot);
}

/** Records new ML samples and follows older ones; errors never stop the cycle. */
async function collectDataset(ds: Any, s: Any, snapshot: Any): Promise<void> {
  const now = Date.now();
  try {
    recordSamples(ds, snapshot, s.lastSignals, s.lastRegime, s.authorities, now);
    const prices: Record<string, number> = {};
    for (const t of snapshot.tokens ?? []) if (t.priceUsd > 0) prices[t.mint] = t.priceUsd;
    const missing = unpricedMints(ds, snapshot.tokens).slice(0, 100);
    if (missing.length) Object.assign(prices, await jupiterPrices(missing).catch(() => ({})));
    updateLabels(ds, prices, Date.now());
  } catch (error) {
    ds.lastError = error instanceof Error ? error.message : "dataset step failed";
  }
}

/** Forget wallet poll times so the next pass polls every wallet. */
export function pollWalletsSoon(s: Any) {
  for (const cursor of Object.values(s.walletTracking?.cursors ?? {})) (cursor as Any).polledAt = 0;
}
