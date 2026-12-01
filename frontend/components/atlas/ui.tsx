"use client";

import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { sign } from "@/lib/format";
import type { Resource } from "@/lib/use-api";

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="font-heading text-xl font-semibold tracking-tight">{title}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

export function Section({ title, description, children, actions }: { title: string; description?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: "gain" | "loss" | "flat"; hint?: string }) {
  const color = tone === "gain" ? "text-gain" : tone === "loss" ? "text-loss" : "text-foreground";
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`truncate font-mono text-lg tabular-nums ${color}`}>{value}</span>
      {hint ? <span className="truncate text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">{children}</div>;
}

export function Pnl({ value, children }: { value: string | number | null | undefined; children: ReactNode }) {
  const tone = sign(value);
  const color = tone === "gain" ? "text-gain" : tone === "loss" ? "text-loss" : "";
  return <span className={`font-mono tabular-nums ${color}`}>{children}</span>;
}

const GOOD = new Set(["ok", "live", "running", "filled", "BUY", "active", "TRADEABLE", "open", "enabled"]);
const BAD = new Set(["down", "disabled", "stale", "rejected", "AVOID", "SELL", "NO TRADE", "unavailable", "error", "warning", "stopped"]);

export function Status({ value }: { value: string }) {
  if (GOOD.has(value)) {
    return (
      <Badge variant="outline" className="border-gain/40 text-gain">
        {value}
      </Badge>
    );
  }
  if (BAD.has(value)) {
    return (
      <Badge variant="outline" className="border-loss/40 text-loss">
        {value}
      </Badge>
    );
  }
  return <Badge variant="secondary">{value}</Badge>;
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Empty className="border border-dashed border-border py-8">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Loading and error states for a polled resource; renders children once data exists. */
export function Loaded<T>({ resource, children }: { resource: Resource<T>; children: (data: T) => ReactNode }) {
  if (resource.data !== null) {
    return (
      <>
        {resource.error ? (
          <p className="text-xs text-loss" role="status">
            Refresh failed: {resource.error}. Showing the last loaded data.
          </p>
        ) : null}
        {children(resource.data)}
      </>
    );
  }
  if (resource.error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          <span>{resource.error}</span>
          <Button type="button" variant="outline" className="w-fit" onClick={resource.reload}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "error"; children: ReactNode }) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={`rounded-md border px-3 py-2 text-sm ${tone === "error" ? "border-loss/40 text-loss" : "border-border text-muted-foreground"}`}
    >
      {children}
    </p>
  );
}
