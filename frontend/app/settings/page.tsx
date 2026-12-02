"use client";

import { Settings as SettingsIcon } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

import { EmptyState, Loaded, Notice, PageHeader, Section, Status } from "@/components/atlas/ui";
import { BotControls } from "@/components/atlas/widgets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, browserMode, cloudMode } from "@/lib/api";
import { useSession } from "@/components/atlas/session";
import { mutate, useApi } from "@/lib/use-api";
import type { Overview, PaperSettings, SocialAccount } from "@/lib/types";

type FieldSpec = { key: string; label: string; unit: "pct" | "usd" | "int" | "bps" | "seconds" | "ms" | "hours"; help?: string };

const GROUPS: { title: string; fields: FieldSpec[] }[] = [
  {
    title: "Position sizing and limits",
    fields: [
      { key: "risk_per_trade_pct", label: "Risk per trade", unit: "pct", help: "Equity lost if the stop loss is hit." },
      { key: "max_risk_per_trade_pct", label: "Maximum risk per trade", unit: "pct" },
      { key: "max_position_pct", label: "Maximum position size", unit: "pct", help: "Share of equity." },
      { key: "max_portfolio_exposure_pct", label: "Maximum portfolio exposure", unit: "pct" },
      { key: "max_open_positions", label: "Maximum open positions", unit: "int" },
      { key: "max_entries_per_cycle", label: "Maximum buys per minute", unit: "int", help: "The best-scoring signals go first." },
      { key: "min_minutes_between_entries", label: "Minutes between buys", unit: "int", help: "A pause after each buy so one market move cannot fill every slot." },
      { key: "daily_loss_limit_pct", label: "Daily loss limit", unit: "pct", help: "New entries stop for the rest of the UTC day." },
      { key: "min_order_usd", label: "Minimum order", unit: "usd" },
      { key: "min_liquidity_usd", label: "Minimum token liquidity", unit: "usd" },
    ],
  },
  {
    title: "Exits",
    fields: [
      { key: "stop_loss_pct", label: "Stop loss", unit: "pct", help: "Below the entry price." },
      { key: "partial_take_profit_pct", label: "Partial take profit at", unit: "pct" },
      { key: "partial_take_profit_fraction", label: "Partial take profit sells", unit: "pct", help: "Share of the position." },
      { key: "take_profit_pct", label: "Final take profit at", unit: "pct" },
      { key: "trailing_stop_pct", label: "Trailing stop", unit: "pct", help: "From the high, after the partial take profit." },
      { key: "max_holding_hours", label: "Maximum holding time", unit: "hours" },
    ],
  },
  {
    title: "Execution simulator",
    fields: [
      { key: "max_quote_age_seconds", label: "Maximum data age", unit: "seconds", help: "Older data refuses the trade." },
      { key: "base_slippage_bps", label: "Base slippage", unit: "bps" },
      { key: "latency_ms", label: "Simulated latency", unit: "ms" },
      { key: "latency_drift_bps_per_second", label: "Latency drift per second", unit: "bps" },
      { key: "max_price_impact_pct", label: "Maximum price impact", unit: "pct", help: "Larger orders fill partially." },
      { key: "swap_fee_bps", label: "Swap fee", unit: "bps" },
      { key: "network_fee_usd", label: "Network fee", unit: "usd" },
      { key: "priority_fee_usd", label: "Priority fee", unit: "usd" },
      { key: "signal_max_age_seconds", label: "Signal maximum age", unit: "seconds" },
    ],
  },
];

const SUFFIX: Record<FieldSpec["unit"], string> = { pct: "%", usd: "USD", int: "", bps: "bps", seconds: "s", ms: "ms", hours: "h" };

function toDisplay(value: string | number | undefined, unit: FieldSpec["unit"]): string {
  if (value === undefined) {
    return "";
  }
  if (unit === "pct") {
    return String(Number((Number(value) * 100).toPrecision(10)));
  }
  return String(Number(value));
}

function fromDisplay(value: string, unit: FieldSpec["unit"]): string | number {
  if (unit === "pct") {
    return String(Number((Number(value) / 100).toPrecision(10)));
  }
  if (unit === "int" || unit === "seconds" || unit === "ms" || unit === "hours") {
    return Number(value);
  }
  return value;
}

function RiskForm() {
  const settings = useApi<{ settings: PaperSettings; defaults: PaperSettings }>("/api/v1/paper/settings", 0);
  // Only edited fields live in state; everything else shows the stored value.
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const values: Record<string, string> = {};
  const shown = (fields: FieldSpec[]) => fields.filter((field) => settings.data?.settings[field.key] !== undefined);
  for (const group of GROUPS) {
    for (const field of shown(group.fields)) {
      values[field.key] = edits[field.key] ?? toDisplay(settings.data?.settings[field.key], field.unit);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings.data) {
      return;
    }
    const changed: Record<string, string | number> = {};
    for (const group of GROUPS) {
      for (const field of shown(group.fields)) {
        const original = toDisplay(settings.data.settings[field.key], field.unit);
        if (values[field.key] !== original) {
          if (values[field.key].trim() === "" || !Number.isFinite(Number(values[field.key]))) {
            setMessage({ tone: "error", text: `${field.label} must be a number.` });
            return;
          }
          changed[field.key] = fromDisplay(values[field.key], field.unit);
        }
      }
    }
    if (Object.keys(changed).length === 0) {
      setMessage({ tone: "info", text: "Nothing changed." });
      return;
    }
    setPending(true);
    const problem = await mutate("/api/v1/paper/settings", { method: "PUT", body: JSON.stringify(changed) });
    setPending(false);
    setMessage(problem ? { tone: "error", text: problem } : { tone: "info", text: `Saved ${Object.keys(changed).length} setting(s). The next paper cycle uses them.` });
    if (!problem) {
      setEdits({});
    }
    settings.reload();
  }

  return (
    <Loaded resource={settings}>
      {(body) => (
        <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
          <p className="text-xs text-muted-foreground">Starting capital: {body.settings.starting_capital_usd} USD (fixed once the ledger has its deposit).</p>
          {GROUPS.map((group) => (
            <fieldset key={group.title} className="flex flex-col gap-3">
              <legend className="mb-2 text-sm font-medium">{group.title}</legend>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {shown(group.fields).map((field) => (
                  <div key={field.key} className="flex flex-col gap-1">
                    <Label htmlFor={field.key}>
                      {field.label} {SUFFIX[field.unit] ? <span className="text-muted-foreground">({SUFFIX[field.unit]})</span> : null}
                    </Label>
                    <Input
                      id={field.key}
                      inputMode="decimal"
                      value={values[field.key] ?? ""}
                      onChange={(e) => setEdits((current) => ({ ...current, [field.key]: e.target.value }))}
                      aria-describedby={field.help ? `${field.key}-help` : undefined}
                    />
                    <span id={`${field.key}-help`} className="text-xs text-muted-foreground">
                      {field.help ? `${field.help} ` : ""}Default {toDisplay(body.defaults[field.key], field.unit)}
                    </span>
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
          {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
          <Button type="submit" className="w-fit" disabled={pending}>
            {pending ? "Saving" : "Save risk settings"}
          </Button>
        </form>
      )}
    </Loaded>
  );
}

function WatchlistEditor() {
  const watchlist = useApi<{ wallets: string[]; from_environment: string[] }>("/api/v1/settings/watchlist", 0);
  const [draft, setDraft] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const text = draft ?? (watchlist.data?.wallets ?? []).join("\n");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wallets = text.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
    const problem = await mutate("/api/v1/settings/watchlist", { method: "PUT", body: JSON.stringify({ wallets }) });
    setMessage(problem ? { tone: "error", text: problem } : { tone: "info", text: `Saved ${wallets.length} wallet(s).` });
    if (!problem) {
      setDraft(null);
    }
    watchlist.reload();
  }

  return (
    <Loaded resource={watchlist}>
      {(body) => (
        <form onSubmit={save} className="flex flex-col gap-2">
          <Label htmlFor="watchlist-input">Solana wallet addresses, one per line (public addresses only, never a key)</Label>
          <textarea
            id="watchlist-input"
            rows={5}
            spellCheck={false}
            className="rounded-md border border-input bg-transparent p-2 font-mono text-xs"
            value={text}
            onChange={(e) => setDraft(e.target.value)}
          />
          {body.from_environment.length ? (
            <p className="text-xs text-muted-foreground">Also watched from WATCHED_WALLETS: {body.from_environment.join(", ")}</p>
          ) : null}
          {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
          <Button type="submit" className="w-fit">
            Save watchlist
          </Button>
        </form>
      )}
    </Loaded>
  );
}

function SocialAccounts() {
  const accounts = useApi<{ items: SocialAccount[]; credentials: string }>("/api/v1/social/accounts", 0);
  const [handle, setHandle] = useState("");
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = await mutate("/api/v1/social/accounts", { method: "POST", body: JSON.stringify({ handle }) });
    setMessage(problem ? { tone: "error", text: problem } : { tone: "info", text: `Monitoring @${handle.replace(/^@/, "")}.` });
    if (!problem) {
      setHandle("");
    }
    accounts.reload();
  }

  async function toggle(account: SocialAccount) {
    const problem = await mutate(`/api/v1/social/accounts/${account.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: !account.enabled }),
    });
    setMessage(problem ? { tone: "error", text: problem } : null);
    accounts.reload();
  }

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="x-handle">X handle</Label>
          <Input id="x-handle" placeholder="@handle" value={handle} onChange={(e) => setHandle(e.target.value)} />
        </div>
        <Button type="submit" disabled={!handle.trim()}>
          Add account
        </Button>
      </form>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <Loaded resource={accounts}>
        {(body) => {
          const monitored = body.items.filter((row) => row.monitored);
          return monitored.length === 0 ? (
            <EmptyState title="No monitored accounts">{body.credentials}.</EmptyState>
          ) : (
            <Table>
              <caption className="sr-only">Monitored X accounts</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Handle</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="sr-only">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {monitored.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>@{row.handle}</TableCell>
                    <TableCell>
                      <Status value={row.enabled ? "enabled" : "disabled"} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button type="button" size="sm" variant="outline" onClick={() => void toggle(row)}>
                        {row.enabled ? "Pause" : "Resume"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          );
        }}
      </Loaded>
    </div>
  );
}

function Providers() {
  const status = useApi<Overview>("/api/v1/system/status", 15000);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  async function fetchNow(id: string) {
    setPending(id);
    const problem = await mutate(`/api/v1/providers/${id}/fetch`, { method: "POST" });
    setPending(null);
    setMessage(problem ? `${id}: ${problem}` : `${id}: fetched`);
    status.reload();
  }

  return (
    <Loaded resource={status}>
      {(body) => (
        <div className="flex flex-col gap-2">
          {message ? <Notice>{message}</Notice> : null}
          <Table>
            <caption className="sr-only">Data providers</caption>
            <TableHeader>
              <TableRow>
                <TableHead>Provider</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Detail</TableHead>
                <TableHead className="sr-only">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {body.providers.map((provider) => (
                <TableRow key={provider.id}>
                  <TableCell>{provider.id}</TableCell>
                  <TableCell>
                    <Status value={provider.status} />
                  </TableCell>
                  <TableCell className="max-w-md whitespace-normal text-xs">{provider.detail}</TableCell>
                  <TableCell className="text-right">
                    <Button type="button" size="sm" variant="outline" disabled={pending !== null} onClick={() => void fetchNow(provider.id)}>
                      {pending === provider.id ? "Fetching" : "Test fetch"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">
            {browserMode
              ? "Browser mode: the Helius key is set above. "
              : cloudMode
                ? "Cloud mode: the Helius key is set above and stored on Cloudflare. "
                : ""}
            API keys are set only in the server&apos;s .env file (HELIUS_API_KEY, BIRDEYE_API_KEY, X_BEARER_TOKEN, JUPITER_API_KEY). The dashboard never accepts or shows them.
          </p>
        </div>
      )}
    </Loaded>
  );
}

function HeliusKey() {
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState<boolean | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const { owner, requestSignIn } = useSession();

  useEffect(() => {
    if (cloudMode) {
      api<{ configured: boolean }>("/api/v1/settings/helius")
        .then((body) => setSaved(body.configured))
        .catch(() => setSaved(false));
      return;
    }
    void import("@/lib/local/wallets.js").then(({ readKey }) => setSaved(Boolean(readKey())));
  }, []);

  async function test(value: string) {
    const { testKey } = await import("@/lib/local/wallets.js");
    const slot = await testKey(value);
    return `Connected to Helius (slot ${slot.toLocaleString("en-US")}).`;
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = key.trim();
    if (!value) return;
    setBusy(true);
    if (cloudMode) {
      try {
        const body = await api<{ slot: number }>("/api/v1/settings/helius", { method: "PUT", body: JSON.stringify({ api_key: value }) });
        setKey("");
        setSaved(true);
        setMessage({ tone: "info", text: `Connected to Helius (slot ${body.slot.toLocaleString("en-US")}). Key saved on Cloudflare.` });
      } catch (error) {
        setMessage({ tone: "error", text: error instanceof Error ? error.message : "Not saved" });
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const text = await test(value);
      const { writeKey } = await import("@/lib/local/wallets.js");
      if (!writeKey(value)) throw new Error("this browser blocks storage; the key cannot be saved");
      const { pollWalletsSoon, runNow } = await import("@/lib/local/runner");
      pollWalletsSoon();
      void runNow();
      setKey("");
      setSaved(true);
      setMessage({ tone: "info", text: `${text} Key saved in this browser.` });
    } catch (error) {
      setMessage({ tone: "error", text: `Not saved: ${error instanceof Error ? error.message : "test failed"}` });
    } finally {
      setBusy(false);
    }
  }

  async function onTestSaved() {
    setBusy(true);
    try {
      const { readKey } = await import("@/lib/local/wallets.js");
      setMessage({ tone: "info", text: await test(readKey()) });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "test failed" });
    } finally {
      setBusy(false);
    }
  }

  async function onRemove() {
    if (cloudMode) {
      try {
        const body = await api<{ configured: boolean }>("/api/v1/settings/helius", { method: "DELETE" });
        setSaved(body.configured);
        setMessage({ tone: "info", text: "Key removed." });
      } catch (error) {
        setMessage({ tone: "error", text: error instanceof Error ? error.message : "Remove failed" });
      }
      return;
    }
    const { writeKey } = await import("@/lib/local/wallets.js");
    writeKey("");
    setSaved(false);
    setMessage({ tone: "info", text: "Key removed from this browser." });
  }

  if (cloudMode && !owner) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Status value={saved ? "configured" : "unavailable"} />
        <span className="text-sm text-muted-foreground">Only the owner can set the Helius key.</span>
        <Button type="button" size="sm" variant="outline" onClick={requestSignIn}>
          Owner sign-in
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Helius reads the transactions of the wallets in your watchlist. Get a free key at helius.dev (Dashboard, API Keys).{" "}
        {cloudMode
          ? "The key is tested, then stored on Cloudflare. It is never shown again, never sent to visitors, and not part of a backup."
          : "The key is stored only in this browser and sent only to Helius. It is not part of the account backup."}{" "}
        Never paste a wallet private key or seed phrase here.
      </p>
      <form onSubmit={onSave} className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-64 flex-1 flex-col gap-1">
          <Label htmlFor="helius-key">Helius API key</Label>
          <Input
            id="helius-key"
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder={saved ? "A key is saved. Paste a new one to replace it." : "Paste your Helius API key"}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </div>
        <Button type="button" variant="outline" onClick={() => setShow((v) => !v)}>
          {show ? "Hide" : "Show"}
        </Button>
        <Button type="submit" disabled={busy || !key.trim()}>
          {busy ? "Testing" : "Test and save"}
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <Status value={saved ? "configured" : "unavailable"} />
        {saved ? (
          <>
            {cloudMode ? null : (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void onTestSaved()}>
                Test connection
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" className="text-loss" onClick={() => void onRemove()}>
              Remove key
            </Button>
          </>
        ) : null}
      </div>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </div>
  );
}

type WebhookStatus = {
  active: boolean;
  enabled_at: string | number | null;
  last_delivery_at: number | null;
  deliveries: number;
  transactions: number;
  events: number;
  last_error: string | null;
};

type UsageLimit = { id: string; label: string; period: "day" | "month"; used: number; projected: number; limit: number; budget?: number; allowance_today?: number };
type Usage = { available: boolean; detail?: string; day: string; month: string; today: Record<string, number>; limits: UsageLimit[] };

/** What the deployment spends against the Cloudflare and Helius free plans. */
function FreePlanUsage() {
  const usage = useApi<Usage>("/api/v1/usage", 60000);
  return (
    <Loaded resource={usage}>
      {(u) =>
        !u.available ? (
          <p className="text-sm text-muted-foreground">{u.detail}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {u.limits.map((l) => {
              const share = l.projected / l.limit;
              const color = share >= 0.9 ? "var(--color-loss, #f85149)" : share >= 0.7 ? "#f0b429" : "var(--color-gain, #3fb950)";
              return (
                <div key={l.id} className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                    <span>{l.label}</span>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {l.used.toLocaleString("en-US")} / {l.limit.toLocaleString("en-US")} a {l.period}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="meter" aria-label={l.label} aria-valuemin={0} aria-valuemax={l.limit} aria-valuenow={l.used}>
                    <div className="h-full rounded-full" style={{ width: `${Math.min(100, (l.used / l.limit) * 100)}%`, background: color }} />
                  </div>
                  <span className="text-xs text-muted-foreground">
                    On pace for {l.projected.toLocaleString("en-US")} this {l.period} ({Math.round(share * 100)}% of the free limit)
                    {l.allowance_today != null ? `. The engine may spend ${l.allowance_today.toLocaleString("en-US")} today and stops at ${l.budget?.toLocaleString("en-US")} a month.` : "."}
                  </span>
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">
              Cloudflare limits reset at 00:00 UTC; Helius credits reset each month. Wallet polling, top holders and the webhook are paced so Helius
              stays under budget. Static page loads and duration are not counted here.
            </p>
          </div>
        )
      }
    </Loaded>
  );
}

function InstantWallets() {
  const { owner, requestSignIn } = useSession();
  const [hook, setHook] = useState<WebhookStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  useEffect(() => {
    const load = () =>
      api<{ webhook?: WebhookStatus }>("/api/v1/settings/helius")
        .then((body) => setHook(body.webhook ?? null))
        .catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function change(method: "PUT" | "DELETE") {
    setBusy(true);
    try {
      const body = await api<WebhookStatus>("/api/v1/settings/helius/webhook", { method, body: "{}" });
      setHook(body);
      setMessage({
        tone: "info",
        text: method === "PUT" ? "Instant alerts are on. Helius now sends each watched-wallet transaction to this server within seconds." : "Instant alerts are off. Wallets are polled every 3 minutes.",
      });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Change failed" });
    } finally {
      setBusy(false);
    }
  }

  const last = hook?.last_delivery_at ? new Date(hook.last_delivery_at).toLocaleTimeString() : "none yet";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        With a Helius webhook, a watched wallet&apos;s buy reaches the engine within seconds and the next pass runs right away, instead of waiting for the
        3-minute poll. Polling stays on every 15 minutes as a backstop. Each delivered transaction uses 1 Helius credit.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Status value={hook?.active ? "live" : "unavailable"} />
        {hook?.active ? (
          <span className="text-sm text-muted-foreground">
            Last delivery: {last} · {hook.transactions} transactions · {hook.events} trades
          </span>
        ) : null}
        {!owner ? (
          <Button type="button" size="sm" variant="outline" onClick={requestSignIn}>
            Owner sign-in
          </Button>
        ) : hook?.active ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void change("DELETE")}>
            Turn off
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy} onClick={() => void change("PUT")}>
            {busy ? "Setting up" : "Turn on instant alerts"}
          </Button>
        )}
      </div>
      {hook?.last_error ? <Notice tone="error">{hook.last_error}</Notice> : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </div>
  );
}

function CloudAccount() {
  const { owner, requestSignIn } = useSession();
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function exportAccount() {
    try {
      const state = await api<unknown>("/api/v1/cloud/export");
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `atlas-cloud-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Download failed" });
    }
  }

  async function importAccount(file: File | undefined) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.version !== 2 || !Array.isArray(parsed.positions)) throw new Error("this is not an ATLAS account backup");
      if (!window.confirm("Replace the shared cloud account with this backup? Everyone will see the restored account.")) return;
      const result = await api<{ positions: number; trades: number }>("/api/v1/cloud/import", { method: "POST", body: JSON.stringify(parsed) });
      setMessage({ tone: "info", text: `Backup restored: ${result.positions} positions, ${result.trades} fills.` });
      window.dispatchEvent(new CustomEvent("atlas:portfolio"));
      window.dispatchEvent(new CustomEvent("atlas:paper_trades"));
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Import failed" });
    }
  }

  if (!owner) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">The shared account runs on Cloudflare. Sign in as the owner to download or restore a backup.</p>
        <Button type="button" variant="outline" className="w-fit" onClick={requestSignIn}>
          Owner sign-in
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        One shared account runs on Cloudflare. To move the account from a browser, download its backup in browser mode and restore it here.
        The Helius key is stored separately and is never part of a backup.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void exportAccount()}>
          Download backup
        </Button>
        <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border px-2.5 text-sm">
          Restore backup
          <input type="file" accept="application/json" className="sr-only" onChange={(e) => void importAccount(e.target.files?.[0])} />
        </label>
      </div>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </div>
  );
}

function BrowserAccount() {
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function exportAccount() {
    const { getState } = await import("@/lib/local/runner");
    const blob = new Blob([JSON.stringify(getState(), null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `atlas-account-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function importAccount(file: File | undefined) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.version !== 2 || !Array.isArray(parsed.positions)) throw new Error("this is not an ATLAS account backup");
      if (!window.confirm("Replace the account in this browser with the backup?")) return;
      const { replaceState } = await import("@/lib/local/runner");
      replaceState(parsed);
      setMessage({ tone: "info", text: "Backup restored." });
      window.dispatchEvent(new CustomEvent("atlas:portfolio"));
      window.dispatchEvent(new CustomEvent("atlas:paper_trades"));
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Import failed" });
    }
  }

  async function reset() {
    if (window.prompt("Reset deletes every paper trade in this browser and starts again at $500. Type RESET to confirm.") !== "RESET") {
      return;
    }
    const { resetBrowserAccount } = await import("@/lib/local/server");
    resetBrowserAccount();
    setMessage({ tone: "info", text: "Account reset to the starting capital." });
    window.dispatchEvent(new CustomEvent("atlas:portfolio"));
    window.dispatchEvent(new CustomEvent("atlas:paper_trades"));
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        The account lives in this browser only. A phone and a computer each keep their own. Move it with a backup file.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void exportAccount()}>
          Download backup
        </Button>
        <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border px-2.5 text-sm">
          Restore backup
          <input type="file" accept="application/json" className="sr-only" onChange={(e) => void importAccount(e.target.files?.[0])} />
        </label>
        <Button type="button" variant="outline" className="text-loss" onClick={() => void reset()}>
          Reset account
        </Button>
      </div>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </div>
  );
}

export default function SettingsPage() {
  const status = useApi<Overview>("/api/v1/system/status", 10000);
  return (
    <>
      <PageHeader
        icon={SettingsIcon}
        title="Settings"
        description={
          browserMode
            ? "Every change here is saved in this browser and used by the engine on its next cycle."
            : cloudMode
              ? "Every change here is saved in the shared cloud account and used on the next minute's pass. Only the owner can change it."
              : "Every change here is saved on the server, audited, and used by the worker on its next cycle."
        }
      />
      <Section title="System controls">
        <Loaded resource={status}>{(body) => <BotControls bot={body.bot} onChange={status.reload} />}</Loaded>
      </Section>
      <Section title="Risk parameters">
        <RiskForm />
      </Section>
      {browserMode || cloudMode ? (
        <div id="helius" className="scroll-mt-4">
          <Section title="Helius API key">
            <HeliusKey />
          </Section>
        </div>
      ) : null}
      {cloudMode ? (
        <Section title="Instant wallet alerts">
          <InstantWallets />
        </Section>
      ) : null}
      {cloudMode ? (
        <Section title="Free plan usage">
          <FreePlanUsage />
        </Section>
      ) : null}
      <div id="watchlist" className="scroll-mt-4">
        <Section
          title="Wallet watchlist"
          description={browserMode || cloudMode ? "Up to 25 public addresses of traders to follow, e.g. from Kolscan, GMGN or Axiom profiles. Their buys feed the smart money factor." : undefined}
        >
          <WatchlistEditor />
        </Section>
      </div>
      <div id="social" className="scroll-mt-4">
        <Section title="Monitored X accounts">
          <SocialAccounts />
        </Section>
      </div>
      <Section title="Data providers">
        <Providers />
      </Section>
      <Section title="Strategy configuration">
        <p className="text-sm text-muted-foreground">
          Enable or disable strategies and inspect their versions in the <a href="/strategies" className="underline">Strategy Lab</a>.
        </p>
      </Section>
      {browserMode ? (
        <Section title="Browser account">
          <BrowserAccount />
        </Section>
      ) : null}
      {cloudMode ? (
        <Section title="Cloud account">
          <CloudAccount />
        </Section>
      ) : null}
      <Section title="Notification preferences">
        <p className="text-sm text-muted-foreground">Not implemented yet. No email, push, or chat notifier is configured on the server.</p>
      </Section>
    </>
  );
}
