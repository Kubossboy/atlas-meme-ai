"use client";

import { ArrowLeftRight } from "lucide-react";
import { EmptyState, Loaded, PageHeader, Section, Status } from "@/components/atlas/ui";
import { PositionsTable, TradesTable } from "@/components/atlas/widgets";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, ago, num, price, short, usd } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Page, PaperOrder, Position, Trade } from "@/lib/types";

export default function TradesPage() {
  const open = useApi<Page<Position>>("/api/v1/positions?status=open", 5000, ["paper_trades", "portfolio"]);
  const closed = useApi<Page<Position>>("/api/v1/positions?status=closed&page_size=25", 15000, ["paper_trades"]);
  const trades = useApi<Page<Trade>>("/api/v1/trades?page_size=50", 10000, ["paper_trades"]);
  const orders = useApi<Page<PaperOrder>>("/api/v1/paper/orders?page_size=50", 10000, ["paper_trades"]);

  const refresh = () => {
    open.reload();
    closed.reload();
    trades.reload();
    orders.reload();
  };

  return (
    <>
      <PageHeader
        icon={ArrowLeftRight}
        title="Live Paper Trades"
        description="Simulated positions. Current price is the latest stored observation; closing sells at the simulated executable price with fees."
      />
      <Section title="Open positions">
        <Loaded resource={open}>{(page) => <PositionsTable positions={page.items} onChange={refresh} />}</Loaded>
      </Section>
      <Section title="Fills">
        <Loaded resource={trades}>{(page) => <TradesTable trades={page.items} />}</Loaded>
      </Section>
      <Section title="Orders" description="Every simulated order, including partial and rejected fills.">
        <Loaded resource={orders}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No paper orders yet">{page.detail}</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Paper orders</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Token</TableHead>
                    <TableHead>Side</TableHead>
                    <TableHead className="max-sm:hidden">Reason</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Requested</TableHead>
                    <TableHead className="max-sm:hidden text-right">Quote</TableHead>
                    <TableHead className="max-sm:hidden text-right">Fill price</TableHead>
                    <TableHead className="max-sm:hidden text-right">Quote age</TableHead>
                    <TableHead className="max-sm:hidden">Failure</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.items.map((order) => (
                    <TableRow key={order.id}>
                      <TableCell className="text-xs text-muted-foreground">{ago(order.created_at)}</TableCell>
                      <TableCell>{order.symbol ?? short(order.mint)}</TableCell>
                      <TableCell>{order.side}</TableCell>
                      <TableCell className="max-sm:hidden text-xs">{order.reason.replaceAll("_", " ")}</TableCell>
                      <TableCell>
                        <Status value={order.status} />
                      </TableCell>
                      <TableCell className="text-right font-mono">{usd(order.requested_notional_usd)}</TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono">{price(order.quote_price)}</TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono">{price(order.average_price)}</TableCell>
                      <TableCell className="max-sm:hidden text-right font-mono">
                        {order.quote_age_seconds === null ? EMPTY : `${num(order.quote_age_seconds, 0)}s`}
                      </TableCell>
                      <TableCell className="max-sm:hidden max-w-xs whitespace-normal text-xs">{order.failure_reason ?? EMPTY}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
      </Section>
      <Section title="Closed positions">
        <Loaded resource={closed}>{(page) => <PositionsTable positions={page.items} closed />}</Loaded>
      </Section>
    </>
  );
}
