"use client";

import { ChartLine } from "lucide-react";
import { EquityChart } from "@/components/atlas/equity-chart";
import { EmptyState, Loaded, PageHeader, Pnl, Section, Stat, StatGrid } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, num, pct, sign, signedUsd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, PaperAnalytics, PortfolioPoint } from "@/lib/types";

export default function PerformancePage() {
  const analytics = useApi<PaperAnalytics>("/api/v1/analytics/paper", 15000);
  const history = useApi<Page<PortfolioPoint>>("/api/v1/portfolio/history?page_size=100", 30000);

  return (
    <>
      <PageHeader
        icon={ChartLine}
        title="Performance Analytics"
        description="Statistics over closed paper positions. These are simulated, in-sample results and are not evidence that a strategy is profitable."
      />
      <Loaded resource={analytics}>
        {(body) => (
          <>
            <StatGrid>
              <Stat label="Win rate" value={pct(body.overall.win_rate, 1)} hint={`${body.overall.wins} wins / ${body.overall.losses} losses`} />
              <Stat label="ROI on starting capital" value={pct(body.overall.roi, 2)} tone={sign(body.overall.roi)} />
              <Stat label="Profit factor" value={num(body.overall.profit_factor, 2)} hint="gross profit ÷ gross loss" />
              <Stat label="Maximum drawdown" value={pct(body.overall.max_drawdown_pct, 2)} tone={body.overall.max_drawdown_pct && Number(body.overall.max_drawdown_pct) > 0 ? "loss" : "flat"} />
              <Stat label="Average winning trade" value={signedUsd(body.overall.average_win)} tone={sign(body.overall.average_win)} />
              <Stat label="Average losing trade" value={signedUsd(body.overall.average_loss)} tone={sign(body.overall.average_loss)} />
            </StatGrid>
            {body.overall.closed_trades < 30 ? (
              <p className="text-xs text-muted-foreground">
                {body.overall.closed_trades} closed trades. Fewer than 30 trades say very little; treat every ratio above as noise.
              </p>
            ) : null}
            <Section title="Strategy comparison">
              {body.strategies.length === 0 ? (
                <EmptyState title="No closed trades">{body.detail}</EmptyState>
              ) : (
                <Table>
                  <caption className="sr-only">Strategy comparison</caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Strategy</TableHead>
                      <TableHead className="text-right">Trades</TableHead>
                      <TableHead className="text-right">Win rate</TableHead>
                      <TableHead className="text-right">Realized</TableHead>
                      <TableHead className="text-right">Profit factor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {body.strategies.map((row) => (
                      <TableRow key={row.strategy}>
                        <TableCell>{row.strategy}</TableCell>
                        <TableCell className="text-right font-mono">{row.closed_trades}</TableCell>
                        <TableCell className="text-right font-mono">{pct(row.win_rate, 1)}</TableCell>
                        <TableCell className="text-right">
                          <Pnl value={row.total_realized_pnl}>{signedUsd(row.total_realized_pnl)}</Pnl>
                        </TableCell>
                        <TableCell className="text-right font-mono">{num(row.profit_factor, 2)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Section>
            <Section title="Exit reasons">
              {Object.keys(body.exit_reasons).length === 0 ? (
                <p className="text-sm text-muted-foreground">{EMPTY}</p>
              ) : (
                <ul className="flex flex-wrap gap-2 text-sm">
                  {Object.entries(body.exit_reasons).map(([reason, count]) => (
                    <li key={reason} className="rounded-md border border-border px-2 py-1">
                      <span className="font-mono">{reason}</span> {count}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        )}
      </Loaded>
      <Section title="Performance over time">
        <Loaded resource={history}>
          {(page) =>
            page.items.length < 2 ? (
              <EmptyState title="Not enough history">The equity curve needs at least two portfolio snapshots.</EmptyState>
            ) : (
              <div className="rounded-lg border border-border bg-card p-2">
                <EquityChart points={page.items} height={260} />
              </div>
            )
          }
        </Loaded>
      </Section>
    </>
  );
}
