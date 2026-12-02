"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";

import { Radar } from "lucide-react";

import { ChangeChip, EmptyState, Loaded, Meter, PageHeader, Section, Status, TokenAvatar } from "@/components/atlas/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, ago, compactUsd, num, price, short, toNum } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, TokenDetail, TokenRow } from "@/lib/types";

type SortKey = "liquidity" | "volume" | "market_cap" | "momentum" | "score" | "safety" | "age";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "score", label: "Signal score" },
  { key: "liquidity", label: "Liquidity" },
  { key: "volume", label: "24h volume" },
  { key: "market_cap", label: "Market cap" },
  { key: "momentum", label: "24h change" },
  { key: "safety", label: "Safety" },
  { key: "age", label: "Newest" },
];

function sortValue(row: TokenRow, key: SortKey): number {
  switch (key) {
    case "liquidity":
      return toNum(row.liquidity_usd) ?? -1;
    case "volume":
      return toNum(row.volume_h24) ?? -1;
    case "market_cap":
      return toNum(row.market_cap) ?? -1;
    case "momentum":
      return toNum(row.price_change_24h) ?? -Infinity;
    case "score":
      return row.signal?.score ?? -1;
    case "safety":
      return row.signal?.safety_score ?? -1;
    case "age":
      return new Date(row.observed_at ?? row.retrieved_at).getTime();
  }
}

function TokenDetailPanel({ mint, onClose }: { mint: string; onClose: () => void }) {
  const detail = useApi<TokenDetail>(`/api/v1/tokens/${mint}`, 15000);
  return (
    <Section
      title="Token details"
      actions={
        <button type="button" className="text-xs text-muted-foreground underline" onClick={onClose}>
          Close details
        </button>
      }
    >
      <Loaded resource={detail}>
        {(token) => (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">{token.symbol ?? "Unknown"}</span>
              <span className="text-muted-foreground">{token.name}</span>
              <Status value={token.quality} />
            </div>
            <p className="break-all font-mono text-xs text-muted-foreground">{token.mint}</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <p className="text-xs text-muted-foreground">Price</p>
                <p className="font-mono">{price(token.price_usd)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Liquidity</p>
                <p className="font-mono">{compactUsd(token.liquidity_usd)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Provider</p>
                <p>{token.provider ?? EMPTY}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Observed</p>
                <p>{ago(token.observed_at)}</p>
              </div>
            </div>
            {token.safety ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span>Latest decision</span>
                  <Status value={token.safety.action} />
                  <span className="font-mono text-xs">
                    score {num(token.safety.score, 1)} · risk {num(token.safety.risk_score, 0)}
                  </span>
                </div>
                {token.safety.evidence ? (
                  <ul className="flex flex-col gap-1 text-xs">
                    {token.safety.evidence.confirmed_facts?.map((fact) => (
                      <li key={fact}>Confirmed: {fact}</li>
                    ))}
                    {token.safety.evidence.risk_indicators?.map((risk) => (
                      <li key={risk} className="text-loss">
                        Risk: {risk}
                      </li>
                    ))}
                    {token.safety.evidence.unknown?.length ? (
                      <li className="text-muted-foreground">Unknown: {token.safety.evidence.unknown.join(", ")}</li>
                    ) : null}
                  </ul>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No signal scored for this token yet.</p>
            )}
            <p className="text-xs text-muted-foreground">
              Holder distribution is unavailable: no configured provider returns holder balances.
            </p>
          </div>
        )}
      </Loaded>
    </Section>
  );
}

function Scanner() {
  const router = useRouter();
  const params = useSearchParams();
  const selected = params.get("mint");
  const tokens = useApi<Page<TokenRow>>("/api/v1/tokens?page_size=100", 5000, ["tokens", "signals"]);
  const [query, setQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [action, setAction] = useState("all");
  const [minLiquidity, setMinLiquidity] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("score");

  const rows = useMemo(() => {
    const items = tokens.data?.items ?? [];
    const needle = query.trim().toLowerCase();
    const floor = toNum(minLiquidity) ?? 0;
    return items
      .filter((row) =>
        needle
          ? [row.symbol, row.name, row.mint].some((value) => value?.toLowerCase().includes(needle))
          : true,
      )
      .filter((row) => (action === "all" ? true : (row.signal?.action ?? "none") === action))
      .filter((row) => (floor > 0 ? (toNum(row.liquidity_usd) ?? 0) >= floor : true))
      .sort((a, b) => sortValue(b, sortKey) - sortValue(a, sortKey));
  }, [tokens.data, query, action, minLiquidity, sortKey]);

  function select(mint: string | null) {
    router.replace(mint ? `/tokens?mint=${mint}` : "/tokens", { scroll: false });
  }

  return (
    <>
      <PageHeader
        title="Token Scanner"
        icon={Radar}
        description="Solana tokens discovered from DexScreener's latest profiles, with the latest stored snapshot and signal for each."
      />
      {selected ? <TokenDetailPanel mint={selected} onClose={() => select(null)} /> : null}
      <Section title="Discovered tokens">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="token-search">Search</Label>
            <Input id="token-search" type="search" placeholder="Symbol, name, or mint" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button
            type="button"
            className="justify-self-start text-xs text-muted-foreground underline sm:hidden"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
          >
            {showFilters ? "Hide filters" : "More filters and sorting"}
          </button>
          <div className={`flex flex-col gap-1 ${showFilters ? "" : "max-sm:hidden"}`}>
            <Label htmlFor="token-action">Decision</Label>
            <select
              id="token-action"
              className="h-9 rounded-md border border-input bg-transparent px-2 text-base sm:h-8 sm:text-sm"
              value={action}
              onChange={(e) => setAction(e.target.value)}
            >
              {["all", "BUY", "WAIT", "AVOID", "none"].map((value) => (
                <option key={value} value={value} className="bg-background">
                  {value === "none" ? "not scored" : value}
                </option>
              ))}
            </select>
          </div>
          <div className={`flex flex-col gap-1 ${showFilters ? "" : "max-sm:hidden"}`}>
            <Label htmlFor="token-liquidity">Minimum liquidity (USD)</Label>
            <Input id="token-liquidity" inputMode="numeric" placeholder="10000" value={minLiquidity} onChange={(e) => setMinLiquidity(e.target.value)} />
          </div>
          <div className={`flex flex-col gap-1 ${showFilters ? "" : "max-sm:hidden"}`}>
            <Label htmlFor="token-sort">Sort by</Label>
            <select
              id="token-sort"
              className="h-9 rounded-md border border-input bg-transparent px-2 text-base sm:h-8 sm:text-sm"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
            >
              {SORTS.map((item) => (
                <option key={item.key} value={item.key} className="bg-background">
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Loaded resource={tokens}>
          {(page) =>
            rows.length === 0 ? (
              <EmptyState title={page.items.length ? "No token matches the filters" : "No tokens collected yet"}>
                {page.items.length ? "Clear the search or lower the liquidity floor." : page.detail}
              </EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Discovered tokens</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Token</TableHead>
                    <TableHead className="max-sm:hidden text-right">Price</TableHead>
                    <TableHead className="text-right">24h</TableHead>
                    <TableHead className="max-sm:hidden text-right">Liquidity</TableHead>
                    <TableHead className="max-sm:hidden text-right">Volume 24h</TableHead>
                    <TableHead className="max-sm:hidden text-right">Market cap</TableHead>
                    <TableHead>Decision</TableHead>
                    <TableHead className="max-sm:hidden">Score</TableHead>
                    <TableHead className="max-sm:hidden">Safety</TableHead>
                    <TableHead className="max-sm:hidden">Data</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.mint} data-state={row.mint === selected ? "selected" : undefined}>
                      <TableCell>
                        <button type="button" className="group flex items-center gap-2.5 text-left" onClick={() => select(row.mint)}>
                          <TokenAvatar symbol={row.symbol} />
                          <span className="flex min-w-0 flex-col leading-tight">
                            <span className="max-w-36 truncate font-medium group-hover:underline">{row.symbol ?? "?"}</span>
                            <span className="font-mono text-[11px] text-muted-foreground">{short(row.mint)}</span>
                          </span>
                        </button>
                      </TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{price(row.price_usd)}</TableCell>
                      <TableCell className="text-right">
                        <ChangeChip value={row.price_change_24h} />
                      </TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{compactUsd(row.liquidity_usd)}</TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{compactUsd(row.volume_h24)}</TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{compactUsd(row.market_cap)}</TableCell>
                      <TableCell>{row.signal ? <Status value={row.signal.action} /> : EMPTY}</TableCell>
                      <TableCell className="max-sm:hidden">
                        <Meter value={row.signal?.score} label={`Score for ${row.symbol ?? "token"}`} />
                      </TableCell>
                      <TableCell className="max-sm:hidden">
                        <Meter value={row.signal?.safety_score} good={55} warn={40} label={`Safety for ${row.symbol ?? "token"}`} />
                      </TableCell>
                      <TableCell className="max-sm:hidden text-xs text-muted-foreground">
                        {row.quality} · {ago(row.observed_at ?? row.retrieved_at)}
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

export default function TokensPage() {
  return (
    <Suspense fallback={null}>
      <Scanner />
    </Suspense>
  );
}
