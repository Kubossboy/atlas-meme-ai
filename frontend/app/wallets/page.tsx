"use client";

import { Wallet } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { EmptyState, Loaded, PageHeader, Pnl, Section, Status } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { browserMode } from "@/lib/api";
import { EMPTY, ago, num, pct, short, signedUsd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, WalletRow } from "@/lib/types";

type WatchedRow = WalletRow & { buys: number; sells: number; last_trade_at: string | null; polled_at: string | null; error: string | null };
type ActivityRow = { id: number; wallet: string; mint: string; symbol: string | null; side: string; amount: string; signature: string; at: string | null };
type HotRow = { mint: string; symbol: string | null; buyers: number; sellers: number; last_buy_at: string | null };
type Activity = Page<ActivityRow> & { hot: HotRow[]; window_hours: number; helius: string };

const solscan = (kind: "account" | "tx" | "token", id: string) => `https://solscan.io/${kind}/${id}`;

function ExternalId({ kind, id, keep = 4, label }: { kind: "account" | "tx" | "token"; id: string; keep?: number; label?: string | null }) {
  return (
    <a href={solscan(kind, id)} target="_blank" rel="noreferrer" className="font-mono hover:underline">
      {label ?? short(id, keep)}
    </a>
  );
}

function BrowserWallets() {
  const wallets = useApi<Page<WatchedRow> & { transactions: number }>("/api/v1/wallets?page_size=100", 15000, ["wallets"]);
  const activity = useApi<Activity>("/api/v1/wallets/activity?page_size=100", 15000, ["wallets"]);

  return (
    <>
      <PageHeader
        icon={Wallet}
        title="Smart Wallets"
        description="Traders you follow. Helius reads their transactions every few minutes; a token bought by a watched wallet in the last 6 hours gets the smart money factor."
        actions={
          <Link href="/settings#watchlist" className="text-sm underline underline-offset-2">
            Manage wallets and key
          </Link>
        }
      />
      <Section title="Smart money now" description="Tokens bought by watched wallets in the scoring window, most buyers first.">
        <Loaded resource={activity}>
          {(body) =>
            body.hot.length === 0 ? (
              <EmptyState title="No recent buys by watched wallets">Helius: {body.helius}.</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Tokens bought by watched wallets</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Token</TableHead>
                    <TableHead className="text-right">Buyers</TableHead>
                    <TableHead className="text-right">Sellers</TableHead>
                    <TableHead>Last buy</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {body.hot.map((row) => (
                    <TableRow key={row.mint}>
                      <TableCell>
                        <ExternalId kind="token" id={row.mint} label={row.symbol} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-gain">{row.buyers}</TableCell>
                      <TableCell className="text-right font-mono">{row.sellers}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{ago(row.last_buy_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
      </Section>
      <Section title="Watched wallets">
        <Loaded resource={wallets}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No wallets yet">
                {page.detail}. Paste public addresses of traders (Kolscan, GMGN, Axiom profiles) into the watchlist.
              </EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Watched wallets</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Wallet</TableHead>
                    <TableHead className="text-right">Buys</TableHead>
                    <TableHead className="text-right">Sells</TableHead>
                    <TableHead>Last trade</TableHead>
                    <TableHead>Checked</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.items.map((row) => (
                    <TableRow key={row.address}>
                      <TableCell>
                        <ExternalId kind="account" id={row.address} keep={6} />
                      </TableCell>
                      <TableCell className="text-right font-mono">{row.buys}</TableCell>
                      <TableCell className="text-right font-mono">{row.sells}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{ago(row.last_trade_at)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{ago(row.polled_at)}</TableCell>
                      <TableCell className="max-w-xs whitespace-normal">
                        {row.error ? <span className="text-xs text-loss">{row.error}</span> : <Status value={row.polled_at ? "live" : "waiting"} />}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
      </Section>
      <Section title="Activity" description="Swaps of watched wallets: a token gained while paying SOL, USDC or USDT is a buy; a token sold for them is a sell. Transfers are ignored.">
        <Loaded resource={activity}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No activity yet">{page.detail}.</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Watched wallet activity</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Wallet</TableHead>
                    <TableHead>Side</TableHead>
                    <TableHead>Token</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Transaction</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.items.map((row) => (
                    <TableRow key={`${row.signature}-${row.mint}`}>
                      <TableCell className="text-xs text-muted-foreground">{ago(row.at)}</TableCell>
                      <TableCell>
                        <ExternalId kind="account" id={row.wallet} />
                      </TableCell>
                      <TableCell>
                        <Status value={row.side} />
                      </TableCell>
                      <TableCell>
                        <ExternalId kind="token" id={row.mint} label={row.symbol} />
                      </TableCell>
                      <TableCell className="text-right font-mono">{num(Number(row.amount), 2)}</TableCell>
                      <TableCell>
                        <ExternalId kind="tx" id={row.signature} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
      </Section>
    </>
  );
}

export default function WalletsPage() {
  return browserMode ? <BrowserWallets /> : <ServerWallets />;
}

function ServerWallets() {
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
