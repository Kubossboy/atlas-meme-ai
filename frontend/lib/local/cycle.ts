// One engine pass, shared by browser mode (runner.ts) and the Cloudflare
// Worker (cloud/): poll watched wallets through Helius, fetch the market,
// score, and run the paper cycle. Paper only: nothing here signs or sends.

import { fetchMarket } from "./data.js";
import { runCycle } from "./engine.js";
import { learningStep } from "./learning.js";
import { pollWallets, smartMoney } from "./wallets.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export type CycleOptions = {
  heliusKey: string;
  /** Most Helius requests in one pass (Cloudflare caps subrequests per invocation). */
  walletRequestBudget?: number;
  /** Message shown when there is no Helius key. */
  missingKeyDetail?: string;
};

export async function cycleOnce(s: Any, options: CycleOptions): Promise<void> {
  // Watched wallets first, so tokens they just bought get priced and scored.
  const tracking = (s.walletTracking ??= {});
  const watchlist: string[] = s.watchlist ?? [];
  let walletError: string | null = null;
  try {
    await pollWallets(options.heliusKey, tracking, watchlist, Date.now(), {
      maxRequests: options.walletRequestBudget,
      missingKeyDetail: options.missingKeyDetail,
    });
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
  s.providers.helius = { status: walletError ? `unavailable: ${walletError}` : (tracking.status ?? "not checked yet"), checkedAt };
  const snapshot = { ...market, smartMoney: smart };
  runCycle(s, snapshot, Date.now());
  // Shadow strategies trade the same snapshot; once a day the best one may tune the live strategy.
  const learned = learningStep(s, snapshot, Date.now());
  if (learned) {
    s.log.unshift({ id: s.nextId++, at: Date.now(), kind: "learning", text: `strategy ${learned.kind}: ${learned.notes.join("; ")}` });
  }
}

/** Forget wallet poll times so the next pass polls every wallet. */
export function pollWalletsSoon(s: Any) {
  for (const cursor of Object.values(s.walletTracking?.cursors ?? {})) (cursor as Any).polledAt = 0;
}
