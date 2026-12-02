"use client";

import { BrainCircuit } from "lucide-react";
import { useState } from "react";

import { useSession } from "@/components/atlas/session";
import { Delta, EmptyState, Loaded, Notice, Section, Status } from "@/components/atlas/ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, ago, num, pct, time } from "@/lib/format";
import { mutate, useApi } from "@/lib/use-api";

type Params = {
  weights: Record<string, number>;
  buyScore: number;
  stopLossPct: number;
  takeProfitPct: number;
  partialTakeProfitPct: number;
  trailingStopPct: number;
};
type Stats = {
  closedTrades: number;
  wins: number;
  winRate: number | null;
  realized: number;
  equity: number;
  return: number;
  maxDrawdown: number;
  fitness: number;
};
type Variant = { id: number; name: string; origin: string; created_at: string; params: Params; open_positions: number; stats: Stats };
type Factor = { samples: number; correlation: number | null; avgScoreWinners: number | null; avgScoreLosers: number | null };
type HistoryRow = { id: number; at: string; kind: string; before: Params; after: Params; notes: string[] };
type Learning = {
  enabled: boolean;
  generation: number;
  last_evaluated_at: string;
  next_evaluation_at: string;
  rules: { window_days: number; min_trades: number; min_age_days: number; min_lead: number; fixed: string };
  live: Params;
  variants: Variant[];
  factors: Record<string, Factor>;
  history: HistoryRow[];
};

const FACTOR_LABELS: Record<string, string> = {
  onchain_momentum: "Momentum",
  token_safety: "Safety",
  market: "Market",
  trading_activity: "Activity",
  smart_money: "Smart money",
};

function ParamsLine({ params }: { params: Params }) {
  return (
    <span className="text-xs text-muted-foreground">
      {Object.entries(params.weights)
        .map(([key, value]) => `${FACTOR_LABELS[key] ?? key} ${Math.round(value * 100)}`)
        .join(" · ")}
      {` · BUY ≥ ${params.buyScore} · stop ${pct(params.stopLossPct, 0)} · TP ${pct(params.takeProfitPct, 0)} · trail ${pct(params.trailingStopPct, 0)}`}
    </span>
  );
}

function changes(before: Params, after: Params): string {
  const out: string[] = [];
  for (const key of Object.keys(after.weights)) {
    const a = before.weights[key];
    const b = after.weights[key];
    if (Math.abs(a - b) >= 0.001) out.push(`${FACTOR_LABELS[key] ?? key} ${Math.round(a * 100)}→${Math.round(b * 100)}`);
  }
  if (before.buyScore !== after.buyScore) out.push(`BUY ${before.buyScore}→${after.buyScore}`);
  for (const [key, label] of [
    ["stopLossPct", "stop"],
    ["takeProfitPct", "TP"],
    ["partialTakeProfitPct", "partial TP"],
    ["trailingStopPct", "trail"],
  ] as const) {
    if (Math.abs(before[key] - after[key]) >= 0.0005) out.push(`${label} ${pct(before[key], 0)}→${pct(after[key], 0)}`);
  }
  return out.join(", ") || "no parameter change";
}

export function SelfLearning() {
  const learning = useApi<Learning>("/api/v1/learning", 30000, ["paper_trades"]);
  const { owner, requestSignIn } = useSession();
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function run(label: string, path: string, init: RequestInit, confirmText?: string) {
    if (!owner) {
      requestSignIn();
      return;
    }
    if (confirmText && !window.confirm(confirmText)) return;
    setPending(label);
    const problem = await mutate(path, init);
    setPending(null);
    setMessage(problem ? { tone: "error", text: problem } : { tone: "info", text: `${label}: done.` });
    learning.reload();
  }

  return (
    <Section
      title="Self-learning"
      description="Shadow strategies paper-trade the same market. Once a day the best one may tune the live strategy in small steps, and factor weights learn from closed trades."
    >
      <Loaded resource={learning}>
        {(body) => {
          const ranked = [...body.variants].sort((a, b) => b.stats.fitness - a.stats.fitness);
          return (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <BrainCircuit className="size-4 text-muted-foreground" aria-hidden />
                  <Status value={body.enabled ? "enabled" : "disabled"} />
                  <span className="text-muted-foreground">
                    Generation {body.generation} · last review {ago(body.last_evaluated_at)} · next {time(body.next_evaluation_at)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending !== null}
                    onClick={() => void run("Review", "/api/v1/learning/evaluate", { method: "POST" })}
                  >
                    {pending === "Review" ? "Reviewing" : "Review now"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={body.enabled ? "outline" : "default"}
                    disabled={pending !== null}
                    onClick={() =>
                      void run(body.enabled ? "Auto-apply off" : "Auto-apply on", "/api/v1/learning", {
                        method: "PATCH",
                        body: JSON.stringify({ enabled: !body.enabled }),
                      })
                    }
                  >
                    {body.enabled ? "Turn auto-apply off" : "Turn auto-apply on"}
                  </Button>
                </div>
              </div>
              {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

              <div className="rounded-lg border border-border p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Live strategy now</p>
                <ParamsLine params={body.live} />
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Shadow strategies, last {body.rules.window_days} days
                </h4>
                <Table>
                  <caption className="sr-only">Shadow strategies ranked by fitness</caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Strategy</TableHead>
                      <TableHead className="text-right">Return</TableHead>
                      <TableHead className="text-right">Max DD</TableHead>
                      <TableHead className="text-right">Fitness</TableHead>
                      <TableHead className="text-right">Closed</TableHead>
                      <TableHead className="text-right">Win rate</TableHead>
                      <TableHead className="text-right">Open</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ranked.map((v) => (
                      <TableRow key={v.id}>
                        <TableCell className="max-w-md whitespace-normal">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-medium">
                              {v.name}
                              {v.origin === "live" ? <span className="ml-2 text-xs text-muted-foreground">mirrors live</span> : null}
                            </span>
                            <ParamsLine params={v.params} />
                            <span className="text-[11px] text-muted-foreground">since {time(v.created_at)}</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Delta value={v.stats.return}>{pct(Math.abs(v.stats.return), 1)}</Delta>
                        </TableCell>
                        <TableCell className="text-right font-mono">{pct(v.stats.maxDrawdown, 1)}</TableCell>
                        <TableCell className="text-right font-mono">{num(v.stats.fitness, 3)}</TableCell>
                        <TableCell className="text-right font-mono">
                          {v.stats.closedTrades}
                          <span className="text-muted-foreground">/{body.rules.min_trades}</span>
                        </TableCell>
                        <TableCell className="text-right font-mono">{v.stats.winRate == null ? EMPTY : pct(v.stats.winRate, 0)}</TableCell>
                        <TableCell className="text-right font-mono">{v.open_positions}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="mt-2 text-xs text-muted-foreground">
                  Fitness = return minus half the max drawdown. A challenger can move the live strategy only with {body.rules.min_trades}+ closed
                  trades, {body.rules.min_age_days}+ days of age, a positive return, and a lead of {num(body.rules.min_lead, 2)}. Never changed:{" "}
                  {body.rules.fixed}.
                </p>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Learning from closed trades</h4>
                <Table>
                  <caption className="sr-only">Factor evidence</caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Factor</TableHead>
                      <TableHead className="text-right">Trades</TableHead>
                      <TableHead className="text-right">Score link to profit</TableHead>
                      <TableHead className="text-right">Avg score, winners</TableHead>
                      <TableHead className="text-right">Avg score, losers</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {Object.entries(body.factors).map(([key, row]) => (
                      <TableRow key={key}>
                        <TableCell>{FACTOR_LABELS[key] ?? key}</TableCell>
                        <TableCell className="text-right font-mono">
                          {row.samples}
                          <span className="text-muted-foreground">/{body.rules.min_trades}</span>
                        </TableCell>
                        <TableCell className="text-right">
                          {row.correlation == null ? EMPTY : <Delta value={row.correlation}>{num(Math.abs(row.correlation), 2)}</Delta>}
                        </TableCell>
                        <TableCell className="text-right font-mono">{num(row.avgScoreWinners, 0)}</TableCell>
                        <TableCell className="text-right font-mono">{num(row.avgScoreLosers, 0)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="mt-2 text-xs text-muted-foreground">
                  A positive link means higher scores of that factor came with better trades. With {body.rules.min_trades}+ trades a factor&apos;s
                  weight moves at most 10% a day toward its evidence.
                </p>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Changes</h4>
                {body.history.length === 0 ? (
                  <EmptyState title="No review yet">The first daily review runs {time(body.next_evaluation_at)}.</EmptyState>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {body.history.map((h) => (
                      <li key={h.id} className="flex flex-col gap-1 rounded-lg border border-border p-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-2">
                            <Status value={h.kind === "applied" ? "active" : h.kind === "reverted" ? "warning" : h.kind} />
                            <span className="text-xs text-muted-foreground">
                              #{h.id} · {time(h.at)}
                            </span>
                          </span>
                          {h.kind === "applied" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={pending !== null}
                              onClick={() =>
                                void run("Revert", `/api/v1/learning/revert/${h.id}`, { method: "POST" }, `Put the live strategy back to before change #${h.id}?`)
                              }
                            >
                              Revert
                            </Button>
                          ) : null}
                        </div>
                        <span className="text-xs">{changes(h.before, h.after)}</span>
                        <ul className="list-disc pl-5 text-xs text-muted-foreground">
                          {h.notes.map((note) => (
                            <li key={note}>{note}</li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          );
        }}
      </Loaded>
    </Section>
  );
}

type DatasetInfo = { stats: { recorded: number; labeled: number; stale: number }; pending: number; labeled_total: number; label: string };
type ModelInfo = {
  version: string | null;
  created_at: string | null;
  threshold: number;
  trees: number;
  features: number;
  notes: string | null;
  metrics: {
    samples?: number;
    test_samples?: number;
    auc?: number | null;
    base_rate?: number;
    selected?: number;
    selected_win_rate?: number | null;
    selected_avg_payoff?: number | null;
    top_features?: string[];
  };
};
type ModelBook = { version: string; started_at: string; open_positions: number; stats: Stats };

const MIN_SAMPLES = 3000;

/** Cloud mode: the bot's own prediction model, its training data, and its shadow book. */
export function PredictionModel() {
  const dataset = useApi<DatasetInfo>("/api/v1/ml/dataset", 60000);
  const model = useApi<{ model: ModelInfo | null; gate: boolean }>("/api/v1/ml/model", 60000);
  const learning = useApi<Learning & { model_gate: boolean; model_book: ModelBook | null }>("/api/v1/learning", 30000, ["paper_trades"]);
  const { owner, requestSignIn } = useSession();
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function toggleGate(enabled: boolean) {
    if (!owner) {
      requestSignIn();
      return;
    }
    const problem = await mutate("/api/v1/learning/model-gate", { method: "PATCH", body: JSON.stringify({ enabled }) });
    setMessage(problem ? { tone: "error", text: problem } : { tone: "info", text: enabled ? "Live buys now also need the model's approval." : "Model gate off." });
    model.reload();
    learning.reload();
  }

  const info = model.data?.model ?? null;
  const book = learning.data?.model_book ?? null;
  const labeled = dataset.data?.labeled_total ?? 0;
  return (
    <Section
      title="Prediction model"
      description="ATLAS's own machine-learning model (LightGBM, trained with ml/train.py on the bot's data). Every 5 minutes each liquid token is recorded with what the bot saw; an hour later it is labeled a win if it rose 20% before it fell 15%."
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Training data</span>
          <span className="text-muted-foreground">
            {num(labeled, 0)} labeled samples · {num(dataset.data?.pending ?? 0, 0)} being followed ·{" "}
            {labeled >= MIN_SAMPLES ? "enough to train" : `${Math.min(100, Math.round((labeled / MIN_SAMPLES) * 100))}% of the ${num(MIN_SAMPLES, 0)} needed for a first model`}
          </span>
        </div>
        {info ? (
          <div className="flex flex-col gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Status value="active" />
              <span>
                Model {info.version} · {info.trees} trees · buys at ≥ {pct(info.threshold, 0)} win chance
              </span>
            </div>
            <span className="text-muted-foreground">
              Test on unseen recent data: AUC {num(info.metrics.auc ?? null, 3)} · base win rate {pct(info.metrics.base_rate ?? null, 1)} · picks{" "}
              {num(info.metrics.selected ?? null, 0)} won {pct(info.metrics.selected_win_rate ?? null, 1)} · avg payoff{" "}
              {pct(info.metrics.selected_avg_payoff ?? null, 1)} per trade
            </span>
            {info.notes ? <span className="text-muted-foreground">{info.notes}</span> : null}
            {info.metrics.top_features?.length ? (
              <span className="text-xs text-muted-foreground">Most useful facts: {info.metrics.top_features.join(", ")}</span>
            ) : null}
          </div>
        ) : (
          <EmptyState title="No model yet">The first model can be trained once enough labeled samples exist. Until then the bot trades with its scoring rules.</EmptyState>
        )}
        {book ? (
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Model shadow book (since {time(book.started_at)})</span>
            <span className="text-muted-foreground">
              Equity {num(book.stats.equity, 2)} USD · return <Delta value={book.stats.return}>{pct(book.stats.return, 1)}</Delta> · {book.stats.closedTrades} closed trades · win rate{" "}
              {pct(book.stats.winRate, 0)} · {book.open_positions} open
            </span>
          </div>
        ) : null}
        {info ? (
          <div className="flex flex-wrap items-center gap-3">
            <Status value={model.data?.gate ? "enabled" : "disabled"} />
            <span className="text-sm text-muted-foreground">Model gate: live buys also need the model&apos;s approval. It can only block buys, never add them.</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void toggleGate(!model.data?.gate)}>
              {model.data?.gate ? "Turn off" : "Turn on"}
            </Button>
          </div>
        ) : null}
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      </div>
    </Section>
  );
}
