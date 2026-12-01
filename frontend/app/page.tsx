"use client";

import { Loaded, PageHeader, Section, Stat, StatGrid, Status } from "@/components/atlas/ui";
import { BotControls, PositionsTable, SignalsTable, TradesTable } from "@/components/atlas/widgets";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct, sign, signedUsd, usd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { MarketRegime, Overview, PaperAnalytics, Page, Portfolio, Position, SignalRow, Trade } from "@/lib/types";

export default function OverviewPage() {
  const status = useApi<Overview>("/api/v1/system/status");
  const portfolio = useApi<Portfolio>("/api/v1/portfolio", 5000, ["portfolio", "paper_trades"]);
  const analytics = useApi<PaperAnalytics>("/api/v1/analytics/paper", 15000, ["paper_trades"]);
  const positions = useApi<Page<Position>>("/api/v1/positions?status=open", 5000, ["paper_trades", "portfolio"]);
  const trades = useApi<Page<Trade>>("/api/v1/trades?page_size=8", 5000, ["paper_trades"]);
  const signals = useApi<Page<SignalRow>>("/api/v1/signals?page_size=8", 5000, ["signals"]);
  const regime = useApi<MarketRegime>("/api/v1/analytics/performance", 15000);

  const refresh = () => {
    status.reload();
    portfolio.reload();
    positions.reload();
  };

  return (
    <>
      <PageHeader
        title="Overview"
        description="Virtual $500 paper account. Every number below is read from the backend ledger and stored observations."
      />

      <Loaded resource={portfolio}>
        {(book) =>
          book.status !== "ok" ? (
            <p className="text-sm text-muted-foreground">{book.detail}</p>
          ) : (
            <StatGrid>
              <Stat label="Cash balance" value={usd(book.cash)} />
              <Stat label="Total equity" value={usd(book.equity)} hint={`started at ${usd(book.starting_capital)}`} />
              <Stat label="Realized PnL" value={signedUsd(book.realized_pnl)} tone={sign(book.realized_pnl)} />
              <Stat label="Unrealized PnL" value={signedUsd(book.unrealized_pnl)} tone={sign(book.unrealized_pnl)} />
              <Stat label="Daily PnL" value={signedUsd(book.daily_pnl)} tone={sign(book.daily_pnl)} />
              <Stat
                label="Win rate"
                value={analytics.data?.overall.win_rate ? pct(analytics.data.overall.win_rate, 0) : "—"}
                hint={`${analytics.data?.overall.closed_trades ?? 0} closed trades`}
              />
            </StatGrid>
          )
        }
      </Loaded>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-2">
          <Section title="Active positions">
            <Loaded resource={positions}>{(page) => <PositionsTable positions={page.items} onChange={refresh} />}</Loaded>
          </Section>
          <Section title="Current AI signals" description="Latest scored signals. A signal is not an order.">
            <Loaded resource={signals}>{(page) => <SignalsTable signals={page.items} compact />}</Loaded>
          </Section>
          <Section title="Recent trades">
            <Loaded resource={trades}>{(page) => <TradesTable trades={page.items} />}</Loaded>
          </Section>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Section title="System controls">
            <Loaded resource={status}>{(body) => <BotControls bot={body.bot} onChange={status.reload} />}</Loaded>
          </Section>
          <Section title="Market regime">
            <Loaded resource={regime}>
              {(body) =>
                body.regime ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{body.regime.regime}</span>
                      <Status value={body.regime.recommendation} />
                    </div>
                    <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                      {body.regime.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{body.detail}</p>
                )
              }
            </Loaded>
          </Section>
          <Section title="System health">
            <Loaded resource={status}>
              {(body) => (
                <Table>
                  <caption className="sr-only">Providers and services</caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Component</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(["database", "redis", "worker"] as const).map((key) => (
                      <TableRow key={key}>
                        <TableCell>{key}</TableCell>
                        <TableCell>
                          <Status value={body.health.checks[key].status} />
                        </TableCell>
                      </TableRow>
                    ))}
                    {body.providers.map((provider) => (
                      <TableRow key={provider.id}>
                        <TableCell>{provider.id}</TableCell>
                        <TableCell className="whitespace-normal">
                          <Status value={provider.status} />
                          <span className="ml-2 text-xs text-muted-foreground">{provider.detail}</span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Loaded>
          </Section>
        </div>
      </div>
    </>
  );
}
