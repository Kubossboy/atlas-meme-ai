"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, Notice, Pnl, Status } from "@/components/atlas/ui";
import { EMPTY, ago, num, pct, price, short, signedUsd, time, usd } from "@/lib/format";
import { mutate } from "@/lib/use-api";
import type { BotState, Position, SignalRow, Trade } from "@/lib/types";

export function BotControls({ bot, onChange }: { bot: BotState; onChange: () => void }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "start" | "pause" | "stop") {
    setPending(action);
    setError(null);
    const problem = await mutate(`/api/v1/system/${action}`, { method: "POST" });
    setPending(null);
    if (problem) {
      setError(problem);
    }
    onChange();
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">Bot</span>
        <Status value={bot.state} />
        <span className="text-xs text-muted-foreground">{bot.engines}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={pending !== null || bot.state === "running"} onClick={() => void run("start")}>
          {bot.state === "paused" ? "Resume" : "Start"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending !== null || bot.state !== "running"}
          onClick={() => void run("pause")}
          title="Stops new entries. Open positions keep their stop loss and take profit."
        >
          Pause (stop new entries)
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending !== null || bot.state === "stopped"} onClick={() => void run("stop")}>
          Stop
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Running opens and closes paper positions. Paused only manages exits. Stopped only marks prices.
      </p>
      {error ? <Notice tone="error">{error}</Notice> : null}
    </div>
  );
}

/** Entry notional: initial quantity times the average entry price. */
function entrySize(position: Position): number | null {
  const quantity = Number(position.initial_quantity);
  const entry = Number(position.entry_price);
  return Number.isFinite(quantity) && Number.isFinite(entry) && position.entry_price !== null ? quantity * entry : null;
}

export function PositionsTable({ positions, onChange, closed = false }: { positions: Position[]; onChange?: () => void; closed?: boolean }) {
  const [pending, setPending] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function close(position: Position) {
    if (!window.confirm(`Close the paper position in ${position.symbol ?? short(position.mint)} at the simulated sell price?`)) {
      return;
    }
    setPending(position.id);
    setMessage(null);
    const problem = await mutate(`/api/v1/paper/positions/${position.id}/close`, { method: "POST" });
    setPending(null);
    setMessage(problem ? `Close failed: ${problem}` : null);
    onChange?.();
  }

  if (positions.length === 0) {
    return (
      <EmptyState title={closed ? "No closed paper positions" : "No open paper positions"}>
        {closed
          ? "Positions appear here once an exit closes them."
          : "The engine opens a position only from a fresh BUY signal that passes every risk limit."}
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {message ? <Notice tone="error">{message}</Notice> : null}
      <Table>
        <caption className="sr-only">{closed ? "Closed paper positions" : "Open paper positions"}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>Token</TableHead>
            <TableHead className="text-right">Entry</TableHead>
            <TableHead className="text-right">{closed ? "Exit reason" : "Current"}</TableHead>
            <TableHead className="text-right">Size</TableHead>
            <TableHead className="text-right">{closed ? "Realized" : "Unrealized"}</TableHead>
            {closed ? null : <TableHead className="text-right">Stop</TableHead>}
            {closed ? null : <TableHead className="text-right">Take profit</TableHead>}
            <TableHead className="text-right">Fees</TableHead>
            <TableHead>{closed ? "Closed" : "Opened"}</TableHead>
            {closed || !onChange ? null : <TableHead className="sr-only">Actions</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {positions.map((position) => (
            <TableRow key={position.id}>
              <TableCell>
                <Link href={`/tokens?mint=${position.mint ?? ""}`} className="font-medium hover:underline">
                  {position.symbol ?? short(position.mint)}
                </Link>
                <span className="ml-2 font-mono text-xs text-muted-foreground">#{position.id}</span>
              </TableCell>
              <TableCell className="text-right font-mono">{price(position.entry_price)}</TableCell>
              <TableCell className="text-right font-mono">
                {closed ? position.exit_reason ?? EMPTY : price(position.last_price)}
              </TableCell>
              <TableCell className="text-right font-mono">
                {closed ? usd(entrySize(position)) : usd(position.market_value_usd)}
              </TableCell>
              <TableCell className="text-right">
                {closed ? (
                  <Pnl value={position.realized_pnl_usd}>{signedUsd(position.realized_pnl_usd)}</Pnl>
                ) : (
                  <Pnl value={position.unrealized_pnl_usd}>{signedUsd(position.unrealized_pnl_usd)}</Pnl>
                )}
              </TableCell>
              {closed ? null : (
                <TableCell className="text-right font-mono">
                  {price(position.stop_price)}
                  {position.partial_taken ? <span className="block text-xs text-muted-foreground">trail {pct(position.trailing_stop_pct, 0)}</span> : null}
                </TableCell>
              )}
              {closed ? null : (
                <TableCell className="text-right font-mono">
                  {position.partial_taken ? EMPTY : price(position.partial_take_profit_price)}
                  <span className="block text-xs text-muted-foreground">final {price(position.take_profit_price)}</span>
                </TableCell>
              )}
              <TableCell className="text-right font-mono">{usd(position.fees_usd, 3)}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{time(closed ? position.closed_at : position.opened_at)}</TableCell>
              {closed || !onChange ? null : (
                <TableCell className="text-right">
                  <Button type="button" size="sm" variant="outline" disabled={pending === position.id} onClick={() => void close(position)}>
                    {pending === position.id ? "Closing" : "Close"}
                  </Button>
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function TradesTable({ trades }: { trades: Trade[] }) {
  if (trades.length === 0) {
    return <EmptyState title="No paper trades yet">Simulated fills are listed here with their fees and slippage.</EmptyState>;
  }
  return (
    <Table>
      <caption className="sr-only">Paper trades</caption>
      <TableHeader>
        <TableRow>
          <TableHead>Time</TableHead>
          <TableHead>Token</TableHead>
          <TableHead>Side</TableHead>
          <TableHead>Reason</TableHead>
          <TableHead className="text-right">Price</TableHead>
          <TableHead className="text-right">Notional</TableHead>
          <TableHead className="text-right">Fee</TableHead>
          <TableHead className="text-right">Slippage</TableHead>
          <TableHead className="text-right">Realized</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {trades.map((trade) => (
          <TableRow key={trade.id}>
            <TableCell className="text-xs text-muted-foreground">{time(trade.executed_at)}</TableCell>
            <TableCell>{trade.symbol ?? short(trade.mint)}</TableCell>
            <TableCell>
              <span className={trade.side === "buy" ? "text-gain" : "text-loss"}>{trade.side}</span>
            </TableCell>
            <TableCell className="text-xs">{trade.reason}</TableCell>
            <TableCell className="text-right font-mono">{price(trade.price)}</TableCell>
            <TableCell className="text-right font-mono">{usd(trade.notional_usd)}</TableCell>
            <TableCell className="text-right font-mono">{usd(trade.fee_usd, 3)}</TableCell>
            <TableCell className="text-right font-mono">{usd(trade.slippage_usd, 3)}</TableCell>
            <TableCell className="text-right">
              {trade.realized_pnl_usd === null ? EMPTY : <Pnl value={trade.realized_pnl_usd}>{signedUsd(trade.realized_pnl_usd)}</Pnl>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function SignalsTable({ signals, compact = false }: { signals: SignalRow[]; compact?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  if (signals.length === 0) {
    return <EmptyState title="No signals scored yet">Scoring waits for stored token observations.</EmptyState>;
  }
  return (
    <Table>
      <caption className="sr-only">Signals</caption>
      <TableHeader>
        <TableRow>
          <TableHead>Token</TableHead>
          <TableHead>Decision</TableHead>
          <TableHead className="text-right">Score</TableHead>
          <TableHead className="text-right">Confidence</TableHead>
          <TableHead className="text-right">Risk</TableHead>
          {compact ? null : <TableHead>Why</TableHead>}
          <TableHead>Age</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {signals.map((signal) => (
          <TableRow key={signal.id} className="align-top">
            <TableCell>
              <Link href={`/tokens?mint=${signal.mint ?? ""}`} className="font-medium hover:underline">
                {signal.symbol ?? short(signal.mint)}
              </Link>
            </TableCell>
            <TableCell>
              <Status value={signal.action} />
            </TableCell>
            <TableCell className="text-right font-mono">{num(signal.scores.score, 1)}</TableCell>
            <TableCell className="text-right font-mono">{num(signal.scores.confidence, 2)}</TableCell>
            <TableCell className="text-right font-mono">{num(signal.scores.risk_score, 0)}</TableCell>
            {compact ? null : (
              <TableCell className="max-w-md whitespace-normal text-xs">
                <p>{(signal.scores.reasons ?? []).join("; ") || "no reason stored"}</p>
                <button
                  type="button"
                  className="mt-1 text-muted-foreground underline underline-offset-2"
                  aria-expanded={open === signal.id}
                  onClick={() => setOpen(open === signal.id ? null : signal.id)}
                >
                  {open === signal.id ? "Hide factors" : "Show factors"}
                </button>
                {open === signal.id ? (
                  <ul className="mt-2 flex flex-col gap-1">
                    {(signal.scores.factors ?? []).map((factor) => (
                      <li key={factor.factor} className={factor.used ? "" : "text-muted-foreground"}>
                        <span className="font-mono">{factor.factor}</span> · weight {factor.weight} ·{" "}
                        {factor.used ? `score ${factor.score}` : "omitted"} — {factor.note}
                      </li>
                    ))}
                    {signal.evidence?.unknown?.length ? <li>Unknown: {signal.evidence.unknown.join(", ")}</li> : null}
                    {signal.evidence?.risk_indicators?.length ? <li>Risk: {signal.evidence.risk_indicators.join(", ")}</li> : null}
                  </ul>
                ) : null}
              </TableCell>
            )}
            <TableCell className="text-xs text-muted-foreground">{ago(signal.created_at)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
