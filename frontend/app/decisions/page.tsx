"use client";

import { BrainCircuit } from "lucide-react";
import { useState } from "react";

import { EmptyState, Loaded, PageHeader, Section, Status } from "@/components/atlas/ui";
import { SignalsTable } from "@/components/atlas/widgets";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { MarketRegime, Page, RiskEvent, SignalRow } from "@/lib/types";

const FILTERS = ["all", "BUY", "WAIT", "AVOID"] as const;

export default function DecisionsPage() {
  const signals = useApi<Page<SignalRow>>("/api/v1/signals?page_size=100", 10000, ["signals"]);
  const risk = useApi<Page<RiskEvent>>("/api/v1/risk/events?page_size=50", 10000);
  const regime = useApi<MarketRegime>("/api/v1/analytics/performance", 15000);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");

  return (
    <>
      <PageHeader
        icon={BrainCircuit}
        title="AI Decision Engine"
        description="Deterministic multi-factor scores. Missing factors are left out and the remaining weights renormalized. Risk checks can veto any BUY."
      />
      <Loaded resource={regime}>
        {(body) =>
          body.regime ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm">
              <span>Market regime</span>
              <span className="font-medium">{body.regime.regime}</span>
              <Status value={body.regime.recommendation} />
              <span className="text-xs text-muted-foreground">
                {body.regime.reasons.join("; ")} · tradeable tokens {body.regime.tradeable_token_count ?? "—"} · scored{" "}
                {ago(body.observed_at)}
              </span>
            </div>
          ) : null
        }
      </Loaded>
      <Section
        title="Candidate tokens"
        description="Latest scores with confidence, risk, and the reasons behind each decision."
        actions={
          <div role="group" aria-label="Filter by decision" className="flex gap-1">
            {FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                className={`rounded-md border px-2 py-1 text-xs ${filter === value ? "border-foreground/40 bg-accent" : "border-border text-muted-foreground"}`}
                onClick={() => setFilter(value)}
              >
                {value}
              </button>
            ))}
          </div>
        }
      >
        <Loaded resource={signals}>
          {(page) => <SignalsTable signals={filter === "all" ? page.items : page.items.filter((row) => row.action === filter)} />}
        </Loaded>
      </Section>
      <Section title="Rejected opportunities" description="Entries the risk engine refused and exits it had to defer.">
        <Loaded resource={risk}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No risk rejections">{page.detail}</EmptyState>
            ) : (
              <Table>
                <caption className="sr-only">Risk events</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Signal</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.items.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell className="text-xs text-muted-foreground">{ago(event.created_at)}</TableCell>
                      <TableCell className="font-mono text-xs">{event.kind}</TableCell>
                      <TableCell className="max-w-lg whitespace-normal text-xs">{event.reason}</TableCell>
                      <TableCell className="font-mono text-xs">{event.signal_id ?? "—"}</TableCell>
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
