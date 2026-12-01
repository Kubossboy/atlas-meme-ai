"use client";

import { Wallet } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { EmptyState, Loaded, PageHeader, Pnl, Section, Status } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, num, pct, short, signedUsd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, WalletRow } from "@/lib/types";

export default function WalletsPage() {
  const wallets = useApi<Page<WalletRow> & { transactions: number }>("/api/v1/wallets?page_size=100", 15000, ["wallets"]);
  const watchlist = useApi<{ wallets: string[]; from_environment: string[] }>("/api/v1/settings/watchlist", 30000);
  const [selected, setSelected] = useState<string | null>(null);

  const ranked = useMemo(
    () =>
      [...(wallets.data?.items ?? [])].sort(
        (a, b) => (b.metrics?.reputation_score ?? -1) - (a.metrics?.reputation_score ?? -1),
      ),
    [wallets.data],
  );
  const watched = new Set([...(watchlist.data?.wallets ?? []), ...(watchlist.data?.from_environment ?? [])]);
  const profile = ranked.find((row) => row.address === selected) ?? null;

  return (
    <>
      <PageHeader
        icon={Wallet}
        title="Smart Wallets"
        description="Wallets observed on chain. Only swaps with a stored realized result count toward performance; uncertain activity is excluded and counted."
        actions={
          <Link href="/settings#watchlist" className="text-sm underline underline-offset-2">
            Manage watchlist
          </Link>
        }
      />
      {profile ? (
        <Section title="Wallet profile" actions={<button type="button" className="text-xs underline" onClick={() => setSelected(null)}>Close profile</button>}>
          <div className="grid gap-3 rounded-lg border border-border bg-card p-4 text-sm sm:grid-cols-3">
            <p className="break-all font-mono text-xs sm:col-span-3">{profile.address}</p>
            <p>Classification: {profile.classification ?? "unclassified"}</p>
            <p>Reliable sample: {profile.metrics?.reliable ? "yes" : "no"} ({profile.metrics?.reliable_sample_size ?? 0} closed swaps)</p>
            <p>Excluded uncertain events: {profile.metrics?.excluded_uncertain_events ?? 0}</p>
            <p>Realized PnL: {signedUsd(profile.metrics?.realized_pnl_usd)}</p>
            <p>Win rate: {pct(profile.metrics?.win_rate, 0)}</p>
            <p>Max drawdown: {signedUsd(profile.metrics?.max_drawdown_usd === null || profile.metrics?.max_drawdown_usd === undefined ? null : -Math.abs(profile.metrics.max_drawdown_usd))}</p>
            <p className="text-xs text-muted-foreground sm:col-span-3">
              Per-wallet trade history needs parsed swap history (Helius enhanced transactions), which is not collected yet.
            </p>
          </div>
        </Section>
      ) : null}
      <Section title="Leaderboard" description="Ranked by reputation score. Wallets without a reliable sample rank last.">
        <Loaded resource={wallets}>
          {(page) =>
            ranked.length === 0 ? (
              <EmptyState title="No wallets observed yet">{page.detail}. Add addresses to the watchlist in Settings.</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Wallet leaderboard</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Rank</TableHead>
                    <TableHead>Wallet</TableHead>
                    <TableHead>Classification</TableHead>
                    <TableHead className="text-right">Reputation</TableHead>
                    <TableHead className="text-right">Realized PnL</TableHead>
                    <TableHead className="text-right">Win rate</TableHead>
                    <TableHead>Sample</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ranked.map((row, index) => (
                    <TableRow key={row.address}>
                      <TableCell className="font-mono">{index + 1}</TableCell>
                      <TableCell>
                        <button type="button" className="font-mono hover:underline" onClick={() => setSelected(row.address)}>
                          {short(row.address, 6)}
                        </button>
                        {watched.has(row.address) ? <span className="ml-2 text-xs text-muted-foreground">watched</span> : null}
                      </TableCell>
                      <TableCell>{row.classification ?? EMPTY}</TableCell>
                      <TableCell className="text-right font-mono">{num(row.metrics?.reputation_score, 1)}</TableCell>
                      <TableCell className="text-right">
                        <Pnl value={row.metrics?.realized_pnl_usd}>{signedUsd(row.metrics?.realized_pnl_usd)}</Pnl>
                      </TableCell>
                      <TableCell className="text-right font-mono">{pct(row.metrics?.win_rate, 0)}</TableCell>
                      <TableCell>
                        <Status value={row.metrics?.reliable ? "reliable" : "insufficient"} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
        <p className="text-xs text-muted-foreground">
          {wallets.data ? `${wallets.data.transactions} stored wallet transactions. ` : ""}
          Wallet clusters are not computed yet; the table exists but no clustering job fills it.
        </p>
      </Section>
    </>
  );
}
