"use client";

import { Users } from "lucide-react";
import Link from "next/link";

import { EmptyState, Loaded, PageHeader, Section, Status } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApi } from "@/lib/use-api";
import type { MarketRegime, SocialAccount } from "@/lib/types";

export default function TradersPage() {
  const accounts = useApi<{ items: SocialAccount[]; detail: string; credentials: string }>("/api/v1/social/accounts", 15000);
  const stats = useApi<MarketRegime>("/api/v1/analytics/performance", 30000);
  const monitored = (accounts.data?.items ?? []).filter((row) => row.monitored);

  return (
    <>
      <PageHeader
        icon={Users}
        title="Trader Intelligence"
        description="Tracked callers and how their calls performed. Reliability comes from measured price moves after each call, never from follower counts."
        actions={
          <Link href="/settings#social" className="text-sm underline underline-offset-2">
            Add a trader
          </Link>
        }
      />
      <Section title="Tracked traders">
        <Loaded resource={accounts}>
          {(body) =>
            monitored.length === 0 ? (
              <EmptyState title="No traders tracked">Add X handles in Settings. {body.credentials}.</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Tracked traders</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Handle</TableHead>
                    <TableHead>Monitoring</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {monitored.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>@{row.handle}</TableCell>
                      <TableCell>
                        <Status value={row.enabled ? "enabled" : "disabled"} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </Loaded>
      </Section>
      <Section title="Caller rankings and reliability">
        <Loaded resource={stats}>
          {(body) => (
            <EmptyState title={body.social_performance_rows ? `${body.social_performance_rows} caller performance rows` : "No caller performance yet"}>
              Rankings need stored calls with a price before and after each mention. They appear once X posts are collected and
              the tokens they mention are priced.
            </EmptyState>
          )}
        </Loaded>
      </Section>
    </>
  );
}
