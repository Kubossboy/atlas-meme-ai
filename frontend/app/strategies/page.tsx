"use client";

import { FlaskConical } from "lucide-react";
import { useState } from "react";

import { PredictionModel, SelfLearning } from "@/components/atlas/learning";
import { EmptyState, Loaded, Notice, PageHeader, Section, Status } from "@/components/atlas/ui";
import { cloudMode, staticMode } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { time } from "@/lib/format";
import { mutate, useApi } from "@/lib/use-api";
import type { Page, Strategy, StrategyDetail } from "@/lib/types";

function StrategyCard({ strategy, onChange }: { strategy: Strategy; onChange: () => void }) {
  const detail = useApi<StrategyDetail>(`/api/v1/strategies/${strategy.id}`, 30000);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !strategy.enabled;
    if (next && !window.confirm(`Enable ${strategy.name}? Its BUY signals will open paper positions while the bot is running.`)) {
      return;
    }
    setPending(true);
    setError(null);
    const problem = await mutate(`/api/v1/strategies/${strategy.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: next }),
    });
    setPending(false);
    setError(problem);
    onChange();
    detail.reload();
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-medium">{strategy.name}</h3>
          <Status value={strategy.enabled ? "enabled" : "disabled"} />
        </div>
        <Button type="button" size="sm" variant={strategy.enabled ? "outline" : "default"} disabled={pending} onClick={() => void toggle()}>
          {pending ? "Saving" : strategy.enabled ? "Disable" : "Enable"}
        </Button>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Loaded resource={detail}>
        {(body) => (
          <div className="flex flex-col gap-3 text-sm">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Version history</h4>
            <ul className="flex flex-col gap-2">
              {body.versions.map((version) => (
                <li key={version.id} className="rounded-md border border-border p-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono">v{version.version}</span>
                    <span className="text-muted-foreground">{time(version.created_at)}</span>
                    <Status value={version.approved ? "approved" : "not approved"} />
                  </div>
                  <pre className="mt-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
                    {JSON.stringify(version.config, null, 2)}
                  </pre>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Backtesting: {body.backtesting}.</p>
          </div>
        )}
      </Loaded>
    </div>
  );
}

export default function StrategiesPage() {
  const strategies = useApi<Page<Strategy>>("/api/v1/strategies", 15000);
  return (
    <>
      <PageHeader
        icon={FlaskConical}
        title="Strategy Lab"
        description="Strategy configurations and their versions. A disabled strategy keeps scoring, but its BUY signals never open a paper position."
      />
      <Section title="Strategies" description="Performance per strategy is on the Performance page.">
        <Loaded resource={strategies}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState title="No strategy stored yet">The intelligence job creates multi-signal v1 on its first scoring pass.</EmptyState>
            ) : (
              <div className="grid gap-4 xl:grid-cols-2">
                {page.items.map((strategy) => (
                  <StrategyCard key={strategy.id} strategy={strategy} onChange={strategies.reload} />
                ))}
              </div>
            )
          }
        </Loaded>
      </Section>
      {staticMode ? <SelfLearning /> : null}
      {cloudMode ? <PredictionModel /> : null}
    </>
  );
}
