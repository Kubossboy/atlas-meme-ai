"use client";

import { ScrollText } from "lucide-react";
import { useMemo, useState } from "react";

import { EmptyState, Loaded, PageHeader, Section, Status } from "@/components/atlas/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { time } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { LogRow, Page, RiskEvent } from "@/lib/types";

type Entry = { key: string; at: string; source: string; level: string; kind: string; message: string };

export default function LogsPage() {
  const logs = useApi<Page<LogRow>>("/api/v1/logs?page_size=100", 10000);
  const risk = useApi<Page<RiskEvent>>("/api/v1/risk/events?page_size=100", 10000);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");

  const entries = useMemo(() => {
    const rows: Entry[] = [
      ...(logs.data?.items ?? []).map((row) => ({
        key: `log-${row.id}`,
        at: row.created_at,
        source: "system",
        level: row.level,
        kind: row.event_type,
        message: row.message,
      })),
      ...(risk.data?.items ?? []).map((row) => ({
        key: `risk-${row.id}`,
        at: row.created_at,
        source: "risk",
        level: "warning",
        kind: row.kind,
        message: row.reason,
      })),
    ];
    const needle = query.trim().toLowerCase();
    return rows
      .filter((row) => (source === "all" ? true : row.source === source))
      .filter((row) => (needle ? `${row.kind} ${row.message}`.toLowerCase().includes(needle) : true))
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [logs.data, risk.data, query, source]);

  return (
    <>
      <PageHeader
        icon={ScrollText}
        title="Activity Logs"
        description="System events, provider collection results, sign-ins, setting changes, paper cycles, and risk rejections, newest first."
      />
      <Section title="Events">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="log-search">Search</Label>
            <Input id="log-search" type="search" placeholder="Event or message" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="log-source">Source</Label>
            <select id="log-source" className="h-9 rounded-md border border-input bg-transparent px-2 text-base sm:h-8 sm:text-sm" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="all" className="bg-background">All</option>
              <option value="system" className="bg-background">System and providers</option>
              <option value="risk" className="bg-background">Risk decisions</option>
            </select>
          </div>
        </div>
        <Loaded resource={logs}>
          {() =>
            entries.length === 0 ? (
              <EmptyState title="No matching events">Clear the search to see every stored event.</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Activity log</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Level</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead>Message</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{time(row.at)}</TableCell>
                      <TableCell className="text-xs">{row.source}</TableCell>
                      <TableCell>
                        <Status value={row.level} />
                      </TableCell>
                      <TableCell className="font-mono text-xs">{row.kind}</TableCell>
                      <TableCell className="max-w-xl whitespace-normal text-xs">{row.message}</TableCell>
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
