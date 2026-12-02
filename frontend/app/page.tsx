"use client";

import Link from "next/link";
import { Activity, ArrowRight, Banknote, Coins, Gauge, LayoutDashboard, Percent, Target, TrendingUp } from "lucide-react";

import { EquityChart } from "@/components/atlas/equity-chart";
import { Delta, EmptyState, Loaded, PageHeader, Section, Stat, Status } from "@/components/atlas/ui";
import { BotControls, PositionsTable, SignalsTable, TradesTable } from "@/components/atlas/widgets";
import { pct, sign, signedUsd, toNum, usd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { MarketRegime, Overview, PaperAnalytics, Page, Portfolio, PortfolioPoint, Position, SignalRow, Trade } from "@/lib/types";

function ViewAll({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
      {children}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
}

function Hero({ book, history }: { book: Portfolio; history: PortfolioPoint[] }) {
  const equity = toNum(book.equity) ?? 0;
  const start = toNum(book.starting_capital) ?? 0;
  const change = equity - start;
  const changePct = start > 0 ? change / start : 0;
  return (
    <section aria-label="Account" className="grid gap-0 overflow-hidden rounded-2xl border border-border bg-card lg:grid-cols-[minmax(0,340px)_1fr]">
      <div className="flex flex-col justify-between gap-6 border-b border-border p-5 lg:border-r lg:border-b-0">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-muted-foreground">Total equity</span>
          <span className="text-5xl font-semibold tracking-tight">{usd(book.equity)}</span>
          <Delta value={change} className="text-sm">
            {signedUsd(change)} ({pct(Math.abs(changePct), 2)}) since start
          </Delta>
        </div>
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Cash</dt>
            <dd className="font-medium">{usd(book.cash)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">In positions</dt>
            <dd className="font-medium">{usd(book.positions_value)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Starting capital</dt>
            <dd className="font-medium">{usd(book.starting_capital)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Drawdown</dt>
            <dd className="font-medium">{pct(book.drawdown_pct, 2)}</dd>
          </div>
        </dl>
      </div>
      <div className="min-w-0 p-3 sm:p-4">
        {history.length < 2 ? (
          <div className="flex h-full min-h-52 items-center justify-center text-sm text-muted-foreground">
            The equity curve appears after two engine passes.
          </div>
        ) : (
          <EquityChart points={history} height={230} />
        )}
      </div>
    </section>
  );
}

export default function OverviewPage() {
  const status = useApi<Overview>("/api/v1/system/status");
  const portfolio = useApi<Portfolio>("/api/v1/portfolio", 5000, ["portfolio", "paper_trades"]);
  const history = useApi<Page<PortfolioPoint>>("/api/v1/portfolio/history?page_size=100", 15000, ["portfolio"]);
  const analytics = useApi<PaperAnalytics>("/api/v1/analytics/paper", 15000, ["paper_trades"]);
  const positions = useApi<Page<Position>>("/api/v1/positions?status=open", 5000, ["paper_trades", "portfolio"]);
  const trades = useApi<Page<Trade>>("/api/v1/trades?page_size=6", 5000, ["paper_trades"]);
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
        icon={LayoutDashboard}
        description="Virtual $500 paper account. Every number below is read from the backend ledger and stored observations."
      />

      <Loaded resource={portfolio}>
        {(book) =>
          book.status !== "ok" ? (
            <EmptyState title="Ledger not started" icon={Banknote}>
              {book.detail}
            </EmptyState>
          ) : (
            <>
              <Hero book={book} history={history.data?.items ?? []} />
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                <Stat label="Cash balance" value={usd(book.cash)} icon={Banknote} hint={`of ${usd(book.equity)} equity`} />
                <Stat label="Realized PnL" value={signedUsd(book.realized_pnl)} tone={sign(book.realized_pnl)} icon={Coins} hint="closed trades" />
                <Stat label="Unrealized PnL" value={signedUsd(book.unrealized_pnl)} tone={sign(book.unrealized_pnl)} icon={TrendingUp} hint="open positions" />
                <Stat label="Daily PnL" value={signedUsd(book.daily_pnl)} tone={sign(book.daily_pnl)} icon={Activity} hint="since 00:00 UTC" />
                <Stat
                  label="Win rate"
                  value={analytics.data?.overall.win_rate ? pct(analytics.data.overall.win_rate, 0) : "—"}
                  icon={Target}
                  hint={`${analytics.data?.overall.closed_trades ?? 0} closed trades`}
                />
                <Stat
                  label="Exposure"
                  value={pct(book.exposure_pct, 1)}
                  icon={Percent}
                  hint={`${book.open_positions} open · limit ${pct(book.limits?.max_portfolio_exposure_pct, 0)}`}
                />
              </div>
            </>
          )
        }
      </Loaded>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-2">
          <Section title="Active positions" actions={<ViewAll href="/trades">All trades</ViewAll>}>
            <Loaded resource={positions}>{(page) => <PositionsTable positions={page.items} onChange={refresh} compact />}</Loaded>
          </Section>
          <Section title="Current AI signals" description="Latest scored signals. A signal is not an order." actions={<ViewAll href="/decisions">Decision engine</ViewAll>}>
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
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 font-medium capitalize">
                        <Gauge className="size-4 text-muted-foreground" aria-hidden />
                        {body.regime.regime}
                      </span>
                      <Status value={body.regime.recommendation} />
                    </div>
                    <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                      {body.regime.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                    {body.regime.tradeable_token_count != null ? (
                      <p className="text-xs text-muted-foreground">{body.regime.tradeable_token_count} tokens with $10k+ liquidity</p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{body.detail}</p>
                )
              }
            </Loaded>
          </Section>
          <Section title="System health" flush>
            <Loaded resource={status}>
              {(body) => (
                <ul className="divide-y divide-border">
                  {(["database", "redis", "worker"] as const).map((key) => (
                    <li key={key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="capitalize">{key}</span>
                      <Status value={body.health.checks[key].status} />
                    </li>
                  ))}
                  {body.providers.map((provider) => (
                    <li key={provider.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="flex min-w-0 flex-col">
                        <span>{provider.id}</span>
                        <span className="truncate text-xs text-muted-foreground">{provider.detail}</span>
                      </span>
                      <Status value={provider.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Loaded>
          </Section>
        </div>
      </div>
    </>
  );
}
