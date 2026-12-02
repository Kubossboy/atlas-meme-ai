"use client";

import Link from "next/link";
import { useState } from "react";

import { PositionDetail } from "@/components/atlas/position-detail";
import { ChevronDown, Pause, Play, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, Meter, Notice, Pnl, Status, TokenAvatar } from "@/components/atlas/ui";
import { EMPTY, ago, pct, price, short, signedUsd, time, toNum, usd } from "@/lib/format";
import { mutate } from "@/lib/use-api";
import type { BotState, Position, SignalRow, Trade } from "@/lib/types";

const TH = "text-[11px] font-medium uppercase tracking-wider text-muted-foreground";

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
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <Status value={bot.state} pulse={bot.state === "running"} />
        <span className="text-right text-xs text-muted-foreground">{bot.engines}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Button type="button" className="h-9" disabled={pending !== null || bot.state === "running"} onClick={() => void run("start")}>
          <Play className="size-3.5" aria-hidden />
          {bot.state === "paused" ? "Resume" : "Start"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-9"
          disabled={pending !== null || bot.state !== "running"}
          onClick={() => void run("pause")}
          title="Stops new entries. Open positions keep their stop loss and take profit."
        >
          <Pause className="size-3.5" aria-hidden />
          Pause
        </Button>
        <Button type="button" variant="outline" className="h-9" disabled={pending !== null || bot.state === "stopped"} onClick={() => void run("stop")}>
          <Square className="size-3.5" aria-hidden />
          Stop
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Pause stops new entries; open positions keep their exits. Stop only marks prices.</p>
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

/** Where the current price sits between the stop and the final target. */
function PriceRange({ position }: { position: Position }) {
  const stop = toNum(position.stop_price);
  const target = toNum(position.take_profit_price);
  const entry = toNum(position.entry_price);
  const now = toNum(position.last_price);
  if (stop === null || target === null || entry === null || now === null || target <= stop) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const at = (x: number) => `${Math.max(0, Math.min(100, ((x - stop) / (target - stop)) * 100))}%`;
  const up = now >= entry;
  return (
    <div className="flex min-w-36 flex-col gap-1" aria-label={`Price ${price(now)} between stop ${price(stop)} and target ${price(target)}`}>
      <div className="relative h-1.5 rounded-full bg-muted">
        <span className={`absolute inset-y-0 rounded-full ${up ? "bg-gain/60" : "bg-loss/60"}`} style={{ left: up ? at(entry) : at(now), right: `calc(100% - ${up ? at(now) : at(entry)})` }} />
        <span className="absolute -top-1 h-3.5 w-px bg-muted-foreground" style={{ left: at(entry) }} title="entry" />
        <span className="absolute -top-1 size-3.5 -translate-x-1/2 rounded-full border-2 border-card bg-foreground" style={{ left: at(now) }} />
      </div>
      <div className="flex justify-between font-mono text-[10px] text-muted-foreground tabular-nums">
        <span>SL {price(stop)}</span>
        <span>TP {price(target)}</span>
      </div>
    </div>
  );
}

function TokenCell({ mint, symbol, sub, link = true }: { mint: string | null; symbol: string | null; sub?: string; link?: boolean }) {
  const inner = (
    <>
      <TokenAvatar symbol={symbol} />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-medium group-hover:underline">{symbol ?? short(mint)}</span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">{sub ?? short(mint)}</span>
      </span>
    </>
  );
  // Inside a position row the whole row opens the position detail, so the name is not a link.
  return link ? (
    <Link href={`/tokens?mint=${mint ?? ""}`} className="group flex items-center gap-2.5">
      {inner}
    </Link>
  ) : (
    <span className="group flex items-center gap-2.5">{inner}</span>
  );
}

export function PositionsTable({
  positions,
  onChange,
  closed = false,
  compact = false,
}: {
  positions: Position[];
  onChange?: () => void;
  closed?: boolean;
  compact?: boolean;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState<Position | null>(null);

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

  const closeButton = (position: Position) =>
    closed || !onChange ? null : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending === position.id}
        onClick={(event) => {
          event.stopPropagation();
          void close(position);
        }}
      >
        {pending === position.id ? "Closing" : "Close"}
      </Button>
    );

  return (
    <div className="flex flex-col gap-3">
      {message ? <Notice tone="error">{message}</Notice> : null}
      {selected ? <PositionDetail id={selected.id} symbol={selected.symbol} onClose={() => setSelected(null)} /> : null}

      {/* Phones: one card per position; tap for the chart and details */}
      <ul className="flex flex-col gap-2 md:hidden">
        {positions.map((position) => {
          const pnl = closed ? position.realized_pnl_usd : position.unrealized_pnl_usd;
          return (
            <li
              key={position.id}
              className="flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-surface-2 p-3 active:bg-muted/40"
              role="button"
              tabIndex={0}
              aria-label={`Details of ${position.symbol ?? "position"}`}
              onClick={() => setSelected(position)}
              onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && setSelected(position)}
            >
              <div className="flex items-center justify-between gap-2">
                <TokenCell link={false} mint={position.mint} symbol={position.symbol} sub={closed ? position.exit_reason ?? undefined : `opened ${ago(position.opened_at)}`} />
                <div className="flex flex-col items-end">
                  <Pnl value={pnl}>{signedUsd(pnl)}</Pnl>
                  <span className="font-mono text-[11px] text-muted-foreground">{usd(closed ? entrySize(position) : position.market_value_usd)}</span>
                </div>
              </div>
              {closed ? null : <PriceRange position={position} />}
              {closeButton(position)}
            </li>
          );
        })}
      </ul>

      {/* Wider screens: table */}
      <div className="hidden md:block">
        <Table>
          <caption className="sr-only">{closed ? "Closed paper positions" : "Open paper positions"}</caption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={TH}>Token</TableHead>
              <TableHead className={`${TH} text-right`}>Entry</TableHead>
              <TableHead className={`${TH} text-right`}>{closed ? "Exit" : "Price"}</TableHead>
              <TableHead className={`${TH} text-right`}>Size</TableHead>
              <TableHead className={`${TH} text-right`}>{closed ? "Realized" : "Unrealized"}</TableHead>
              {closed ? null : <TableHead className={TH}>Stop → target</TableHead>}
              {compact ? null : <TableHead className={`${TH} text-right`}>Fees</TableHead>}
              {compact ? null : <TableHead className={TH}>{closed ? "Closed" : "Opened"}</TableHead>}
              {closed || !onChange ? null : <TableHead className="sr-only">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {positions.map((position) => (
              <TableRow key={position.id} className="cursor-pointer" onClick={() => setSelected(position)} title="Show chart and details">
                <TableCell>
                  <TokenCell link={false} mint={position.mint} symbol={position.symbol} sub={`#${position.id}`} />
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">{price(position.entry_price)}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {closed ? <span className="font-sans text-xs">{position.exit_reason ?? EMPTY}</span> : price(position.last_price)}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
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
                  <TableCell>
                    <PriceRange position={position} />
                    {position.partial_taken ? <span className="text-[11px] text-muted-foreground">partial taken · trail {pct(position.trailing_stop_pct, 0)}</span> : null}
                  </TableCell>
                )}
                {compact ? null : <TableCell className="text-right font-mono tabular-nums">{usd(position.fees_usd, 3)}</TableCell>}
                {compact ? null : (
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{time(closed ? position.closed_at : position.opened_at)}</TableCell>
                )}
                {closed || !onChange ? null : <TableCell className="text-right">{closeButton(position)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function SideChip({ side }: { side: string }) {
  const buy = side === "buy";
  return (
    <span className={`inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium ${buy ? "bg-gain/10 text-gain" : "bg-loss/10 text-loss"}`}>
      {buy ? "Buy" : "Sell"}
      <span className="sr-only"> ({side})</span>
    </span>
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
        <TableRow className="hover:bg-transparent">
          <TableHead className={`max-sm:hidden ${TH}`}>Time</TableHead>
          <TableHead className={TH}>Token</TableHead>
          <TableHead className={TH}>Side</TableHead>
          <TableHead className={TH}>Reason</TableHead>
          <TableHead className={`max-sm:hidden ${TH} text-right`}>Price</TableHead>
          <TableHead className={`max-sm:hidden ${TH} text-right`}>Notional</TableHead>
          <TableHead className={`max-sm:hidden ${TH} text-right`}>Fee</TableHead>
          <TableHead className={`max-sm:hidden ${TH} text-right`}>Slippage</TableHead>
          <TableHead className={`${TH} text-right`}>Realized</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {trades.map((trade) => (
          <TableRow key={trade.id}>
            <TableCell className="max-sm:hidden text-xs whitespace-nowrap text-muted-foreground">{time(trade.executed_at)}</TableCell>
            <TableCell>
              <TokenCell mint={trade.mint} symbol={trade.symbol} />
            </TableCell>
            <TableCell>
              <SideChip side={trade.side} />
            </TableCell>
            <TableCell className="text-xs">{trade.reason.replaceAll("_", " ")}</TableCell>
            <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{price(trade.price)}</TableCell>
            <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{usd(trade.notional_usd)}</TableCell>
            <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{usd(trade.fee_usd, 3)}</TableCell>
            <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{usd(trade.slippage_usd, 3)}</TableCell>
            <TableCell className="text-right">
              {trade.realized_pnl_usd === null ? EMPTY : <Pnl value={trade.realized_pnl_usd}>{signedUsd(trade.realized_pnl_usd)}</Pnl>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const FACTOR_NAMES: Record<string, string> = {
  smart_wallet: "Smart wallets",
  social: "Social",
  onchain_momentum: "Momentum",
  token_safety: "Safety",
  market: "Market",
  trading_activity: "Trading activity",
};

export function SignalsTable({ signals, compact = false }: { signals: SignalRow[]; compact?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  if (signals.length === 0) {
    return <EmptyState title="No signals scored yet">Scoring waits for stored token observations.</EmptyState>;
  }
  return (
    <Table>
      <caption className="sr-only">Signals</caption>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={TH}>Token</TableHead>
          <TableHead className={TH}>Decision</TableHead>
          <TableHead className={TH}>Score</TableHead>
          <TableHead className={`max-sm:hidden ${TH} text-right`}>Confidence</TableHead>
          {compact ? null : <TableHead className={`max-sm:hidden ${TH}`}>Safety</TableHead>}
          {compact ? null : <TableHead className={`max-sm:hidden ${TH}`}>Why</TableHead>}
          <TableHead className={`max-sm:hidden ${TH}`}>Age</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {signals.map((signal) => {
          const safety = signal.scores.risk_score == null ? null : 100 - signal.scores.risk_score;
          return (
            <TableRow key={signal.id} className="align-top">
              <TableCell>
                <TokenCell mint={signal.mint} symbol={signal.symbol} />
              </TableCell>
              <TableCell>
                <Status value={signal.action} />
              </TableCell>
              <TableCell>
                <Meter value={signal.scores.score} label={`Score for ${signal.symbol ?? "token"}`} />
              </TableCell>
              <TableCell className="max-sm:hidden text-right font-mono tabular-nums">{pct(signal.scores.confidence, 0)}</TableCell>
              {compact ? null : (
                <TableCell className="max-sm:hidden">
                  <Meter value={safety} good={55} warn={40} label={`Safety for ${signal.symbol ?? "token"}`} />
                </TableCell>
              )}
              {compact ? null : (
                <TableCell className="max-sm:hidden max-w-md min-w-56 whitespace-normal text-xs">
                  <p>{(signal.scores.reasons ?? []).join("; ") || "no reason stored"}</p>
                  <button
                    type="button"
                    className="mt-1 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                    aria-expanded={open === signal.id}
                    onClick={() => setOpen(open === signal.id ? null : signal.id)}
                  >
                    <ChevronDown className={`size-3.5 transition-transform ${open === signal.id ? "rotate-180" : ""}`} aria-hidden />
                    {open === signal.id ? "Hide factors" : "Show factors"}
                  </button>
                  {open === signal.id ? (
                    <ul className="mt-2 flex flex-col gap-1.5 rounded-lg border border-border bg-surface-2 p-2">
                      {(signal.scores.factors ?? []).map((factor) => (
                        <li key={factor.factor} className="flex items-center justify-between gap-3">
                          <span className={factor.used ? "" : "text-muted-foreground"}>
                            {FACTOR_NAMES[factor.factor] ?? factor.factor}
                            <span className="ml-1 text-muted-foreground">×{factor.weight}</span>
                          </span>
                          {factor.used ? <Meter value={factor.score} label={`${factor.factor} score`} /> : <span className="text-muted-foreground">no data</span>}
                        </li>
                      ))}
                      {signal.evidence?.unknown?.length ? <li className="text-muted-foreground">Unknown: {signal.evidence.unknown.join(", ")}</li> : null}
                      {signal.evidence?.risk_indicators?.length ? <li className="text-loss">Risk: {signal.evidence.risk_indicators.join(", ")}</li> : null}
                    </ul>
                  ) : null}
                </TableCell>
              )}
              <TableCell className="max-sm:hidden text-xs whitespace-nowrap text-muted-foreground">{ago(signal.created_at)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
