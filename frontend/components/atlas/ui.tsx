"use client";

import type { LucideIcon } from "lucide-react";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { sign, toNum } from "@/lib/format";
import type { Resource } from "@/lib/use-api";

export function PageHeader({
  title,
  description,
  actions,
  icon: Icon,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        {Icon ? (
          <span className="mt-0.5 hidden size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground sm:flex">
            <Icon className="size-5" aria-hidden />
          </span>
        ) : null}
        <div className="flex min-w-0 flex-col gap-1">
          {/* On phones the top bar already shows the title. */}
          <h1 className="font-heading text-2xl font-semibold tracking-tight max-lg:sr-only">{title}</h1>
          <p className="max-w-3xl text-sm text-muted-foreground max-sm:line-clamp-2">{description}</p>
        </div>
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

/** A titled card. Most page content sits in one. */
export function Section({
  title,
  description,
  children,
  actions,
  flush = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
}) {
  return (
    <section className="flex min-w-0 flex-col rounded-2xl border border-border bg-card" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </div>
      <div className={flush ? "min-w-0" : "flex min-w-0 flex-col gap-3 p-4"}>{children}</div>
    </section>
  );
}

const TONE_TEXT = { gain: "text-gain", loss: "text-loss", flat: "text-foreground" } as const;

/** Signed change with an arrow, so direction is never color alone. */
export function Delta({ value, children, className = "" }: { value: string | number | null | undefined; children: ReactNode; className?: string }) {
  const tone = sign(value);
  const Icon = tone === "gain" ? ArrowUpRight : tone === "loss" ? ArrowDownRight : Minus;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${tone === "flat" ? "text-muted-foreground" : TONE_TEXT[tone]} ${className}`}>
      <Icon className="size-3.5" aria-hidden />
      {children}
    </span>
  );
}

export function Stat({
  label,
  value,
  tone,
  hint,
  icon: Icon,
  delta,
}: {
  label: string;
  value: string;
  tone?: "gain" | "loss" | "flat";
  hint?: string;
  icon?: LucideIcon;
  delta?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        {Icon ? <Icon className="size-4 shrink-0 text-muted-foreground/70" aria-hidden /> : null}
      </div>
      <span className={`truncate text-xl font-semibold tracking-tight ${TONE_TEXT[tone ?? "flat"]}`}>{value}</span>
      {delta || hint ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          {delta}
          {hint ? <span className="truncate text-xs text-muted-foreground">{hint}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{children}</div>;
}

export function Pnl({ value, children }: { value: string | number | null | undefined; children: ReactNode }) {
  const tone = sign(value);
  const color = tone === "gain" ? "text-gain" : tone === "loss" ? "text-loss" : "";
  return <span className={`font-mono tabular-nums ${color}`}>{children}</span>;
}

const GOOD = new Set(["ok", "live", "running", "filled", "BUY", "active", "TRADEABLE", "open", "enabled", "reliable", "approved", "configured", "buy"]);
const BAD = new Set(["down", "disabled", "rejected", "AVOID", "SELL", "NO TRADE", "unavailable", "error", "stopped", "closed", "sell"]);
const WARN = new Set(["stale", "degraded", "paused", "WAIT", "partial", "warning", "insufficient", "connecting", "deferred", "not approved"]);

/** Status pill: a colored dot plus the word, never color alone. */
export function Status({ value, pulse = false }: { value: string; pulse?: boolean }) {
  const tone = GOOD.has(value) ? "text-gain" : BAD.has(value) ? "text-loss" : WARN.has(value) ? "text-warn" : "text-muted-foreground";
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2 text-xs font-medium text-foreground">
      <span className={`size-1.5 rounded-full bg-current ${tone} ${pulse ? "pulse-dot" : ""}`} aria-hidden />
      {value}
    </span>
  );
}

/**
 * 0–100 meter. The fill carries severity (good / warning / critical by the
 * given thresholds); the track is a quiet step of the same surface.
 */
export function Meter({
  value,
  good = 70,
  warn = 50,
  label,
  showValue = true,
}: {
  value: number | null | undefined;
  good?: number;
  warn?: number;
  label: string;
  showValue?: boolean;
}) {
  const n = toNum(value);
  if (n === null) return <span className="text-xs text-muted-foreground">—</span>;
  const pct = Math.max(0, Math.min(100, n));
  const color = n >= good ? "bg-gain" : n >= warn ? "bg-warn" : "bg-loss";
  return (
    <span className="inline-flex min-w-24 items-center gap-2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(n)} aria-label={label}>
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
        <span className={`block h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </span>
      {showValue ? <span className="w-8 text-right font-mono text-xs tabular-nums">{Math.round(n)}</span> : null}
    </span>
  );
}

/** Neutral monogram for a token. Identity comes from the symbol text, not a color. */
export function TokenAvatar({ symbol, size = "sm" }: { symbol: string | null | undefined; size?: "sm" | "md" }) {
  const text = (symbol ?? "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full border border-border bg-accent font-mono font-semibold text-muted-foreground ${size === "md" ? "size-9 text-xs" : "size-7 text-[10px]"}`}
      aria-hidden
    >
      {text}
    </span>
  );
}

/** Percent change chip with arrow; `value` is in percent points. */
export function ChangeChip({ value }: { value: string | number | null | undefined }) {
  const n = toNum(value);
  if (n === null) return <span className="text-xs text-muted-foreground">—</span>;
  const tone = sign(n);
  const bg = tone === "gain" ? "bg-gain/10 text-gain" : tone === "loss" ? "bg-loss/10 text-loss" : "bg-muted text-muted-foreground";
  const Icon = tone === "gain" ? ArrowUpRight : tone === "loss" ? ArrowDownRight : Minus;
  const text = Math.abs(n) >= 1000 ? `${Math.round(Math.abs(n)).toLocaleString("en-US")}%` : `${Math.abs(n).toFixed(1)}%`;
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums ${bg}`}>
      <Icon className="size-3" aria-hidden />
      {text}
    </span>
  );
}

export function EmptyState({ title, children, icon: Icon }: { title: string; children: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-10 text-center">
      {Icon ? (
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
      ) : null}
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
    </div>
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
      className={`rounded-lg border px-3 py-2 text-sm ${tone === "error" ? "border-loss/40 bg-loss/5 text-loss" : "border-border bg-surface-2 text-muted-foreground"}`}
    >
      {children}
    </p>
  );
}
