"use client";

import { PieChart } from "lucide-react";
import { EquityChart } from "@/components/atlas/equity-chart";
import { EmptyState, Loaded, PageHeader, Section, Stat, StatGrid } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct, short, sign, signedUsd, time, toNum, usd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, Portfolio, PortfolioPoint, Position } from "@/lib/types";

export default function PortfolioPage() {
  const portfolio = useApi<Portfolio>("/api/v1/portfolio", 5000, ["portfolio"]);
  const history = useApi<Page<PortfolioPoint>>("/api/v1/portfolio/history?page_size=100", 30000, ["portfolio"]);
  const positions = useApi<Page<Position>>("/api/v1/positions?status=open");

  return (
    <>
      <PageHeader
        icon={PieChart}
        title="Portfolio"
        description="Cash is the sum of the paper ledger. Equity is cash plus open positions marked at the latest stored price."
      />
      <Loaded resource={portfolio}>
        {(book) =>
          book.status !== "ok" ? (
            <EmptyState title="Ledger not started">{book.detail}</EmptyState>
          ) : (
            <StatGrid>
              <Stat label="Virtual equity" value={usd(book.equity)} />
              <Stat label="Cash balance" value={usd(book.cash)} />
              <Stat label="Exposure" value={pct(book.exposure_pct, 1)} hint={usd(book.positions_value)} />
              <Stat label="Drawdown from peak" value={pct(book.drawdown_pct, 2)} tone={toNum(book.drawdown_pct) ? "loss" : "flat"} hint={`peak ${usd(book.peak_equity)}`} />
              <Stat label="Fees paid" value={usd(book.fees, 3)} hint={`slippage ${usd(book.slippage, 3)}`} />
              <Stat label="Daily PnL" value={signedUsd(book.daily_pnl)} tone={sign(book.daily_pnl)} />
            </StatGrid>
          )
        }
      </Loaded>
      <Section title="Portfolio history" description="Equity from the last 100 portfolio snapshots (one per worker cycle).">
        <Loaded resource={history}>
          {(page) =>
            page.items.length < 2 ? (
              <EmptyState title="Not enough history">At least two snapshots are needed to draw equity over time.</EmptyState>
            ) : (
              <div className="rounded-lg border border-border bg-card p-2">
                <EquityChart points={page.items} />
              </div>
            )
          }
        </Loaded>
      </Section>
      <Section title="Position allocation">
        <Loaded resource={positions}>
          {(page) => {
            const equity = toNum(portfolio.data?.equity) ?? 0;
            const cash = toNum(portfolio.data?.cash) ?? 0;
            if (page.items.length === 0) {
              return <EmptyState title="All cash">No open position. {usd(cash)} is uninvested.</EmptyState>;
            }
            const rows = [
              ...page.items.map((position) => ({
                key: String(position.id),
                label: position.symbol ?? short(position.mint),
                value: toNum(position.market_value_usd) ?? 0,
              })),
              { key: "cash", label: "Cash", value: cash },
            ];
            return (
              <Table>
                <caption className="sr-only">Allocation</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Holding</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                    <TableHead className="w-1/2">Share of equity</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => {
                    const share = equity > 0 ? row.value / equity : 0;
                    return (
                      <TableRow key={row.key}>
                        <TableCell>{row.label}</TableCell>
                        <TableCell className="text-right font-mono">{usd(row.value)}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 rounded bg-muted">
                              <div className="h-1.5 rounded bg-chart-3" style={{ width: `${Math.min(100, share * 100)}%` }} />
                            </div>
                            <span className="w-14 text-right font-mono text-xs">{pct(share, 1)}</span>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            );
          }}
        </Loaded>
      </Section>
      <Section title="Snapshot log">
        <Loaded resource={history}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No snapshots">{page.detail}</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Portfolio snapshots</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead className="text-right">Equity</TableHead>
                    <TableHead className="text-right">Cash</TableHead>
                    <TableHead className="text-right">Realized</TableHead>
                    <TableHead className="text-right">Unrealized</TableHead>
                    <TableHead className="text-right">Positions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.items.slice(0, 20).map((point, index) => (
                    <TableRow key={`${point.captured_at}-${index}`}>
                      <TableCell className="text-xs text-muted-foreground">{time(point.captured_at)}</TableCell>
                      <TableCell className="text-right font-mono">{usd(point.equity)}</TableCell>
                      <TableCell className="text-right font-mono">{usd(point.cash)}</TableCell>
                      <TableCell className="text-right font-mono">{signedUsd(point.realized_pnl)}</TableCell>
                      <TableCell className="text-right font-mono">{signedUsd(point.unrealized_pnl)}</TableCell>
                      <TableCell className="text-right font-mono">{point.open_positions ?? 0}</TableCell>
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
