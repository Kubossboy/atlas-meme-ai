"use client";

import { FormEvent, useEffect, useId, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError, api, apiBase, clearCsrf, wsUrl } from "@/lib/api";
import { EmptyChart } from "@/components/empty-chart";
import type { Health, MarketRegime, NamedStatus, Overview, SignalRow, TokenRow, WalletRow } from "@/lib/types";

type SessionState = "loading" | "anonymous" | "authenticated" | "offline";

function statusVariant(status: string): "default" | "secondary" | "destructive" {
  if (status === "ok") {
    return "default";
  }
  if (status === "down" || status === "disabled" || status === "stale") {
    return "destructive";
  }
  return "secondary";
}

function StatusBadge({ status }: { status: string }) {
  return <Badge variant={statusVariant(status)}>{status}</Badge>;
}

function CheckCard({
  title,
  check,
}: {
  title: string;
  check: { status: string; detail?: string; latency_ms?: number; age_seconds?: number; last_heartbeat?: string | null };
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription>
          <StatusBadge status={check.status} />
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-sm">
        {typeof check.latency_ms === "number" ? (
          <p>Latency {check.latency_ms} ms</p>
        ) : null}
        {typeof check.age_seconds === "number" ? (
          <p>Heartbeat age {check.age_seconds} s</p>
        ) : null}
        {check.last_heartbeat ? <p>Last heartbeat {check.last_heartbeat}</p> : null}
        {check.detail ? <p>{check.detail}</p> : null}
      </CardContent>
    </Card>
  );
}

function StatusTable({
  caption,
  rows,
}: {
  caption: string;
  rows: NamedStatus[];
}) {
  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Nothing registered</EmptyTitle>
          <EmptyDescription>No {caption.toLowerCase()} are registered.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <Table>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Detail</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell>{row.name ?? (row.kind ? `${row.id} (${row.kind})` : row.id)}</TableCell>
            <TableCell>
              <StatusBadge status={row.status} />
            </TableCell>
            <TableCell className="whitespace-normal">{row.detail}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function DashboardApp() {
  const formId = useId();
  const errorId = useId();
  const usernameRef = useRef<HTMLInputElement>(null);
  const [session, setSession] = useState<SessionState>("loading");
  const [username, setUsername] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [signals, setSignals] = useState<SignalRow[]>([]);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [regime, setRegime] = useState<MarketRegime | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [socketState, setSocketState] = useState("disconnected");
  const [socketHealth, setSocketHealth] = useState<Health | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ authenticated: boolean; username: string }>("/api/v1/auth/session")
      .then((body) => {
        if (cancelled) {
          return;
        }
        setUsername(body.username);
        setSession("authenticated");
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        if (error instanceof ApiError && error.status === 401) {
          setSession("anonymous");
          return;
        }
        setSession("offline");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (session !== "authenticated") {
      return;
    }
    let cancelled = false;
    let timer = 0;

    async function load() {
      try {
        const [body, tokenPage, signalPage, walletPage, market] = await Promise.all([
          api<Overview>("/api/v1/system/status"),
          api<{ items: TokenRow[] }>("/api/v1/tokens"),
          api<{ items: SignalRow[] }>("/api/v1/signals"),
          api<{ items: WalletRow[] }>("/api/v1/wallets"),
          api<MarketRegime>("/api/v1/analytics/performance"),
        ]);
        if (cancelled) {
          return;
        }
        setOverview(body);
        setTokens(tokenPage.items);
        setSignals(signalPage.items);
        setWallets(walletPage.items);
        setRegime(market);
        setOverviewError(null);
        setUsername(body.username);
      } catch (error: unknown) {
        if (cancelled) {
          return;
        }
        if (error instanceof ApiError && error.status === 401) {
          setSession("anonymous");
          setOverview(null);
          return;
        }
        setOverviewError(error instanceof Error ? error.message : "Overview failed");
      }
    }

    void load();
    timer = window.setInterval(() => {
      void load();
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session]);

  useEffect(() => {
    if (session !== "authenticated") {
      return;
    }
    let socket: WebSocket | null = null;
    let stopped = false;
    let retry = 0;

    function connect() {
      if (stopped) {
        return;
      }
      setSocketState("connecting");
      socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        setSocketState("connected");
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as Health;
          if (message.checks) {
            setSocketHealth(message);
          }
        } catch {
          setSocketState("disconnected");
        }
      };
      socket.onerror = () => {
        setSocketState("disconnected");
      };
      socket.onclose = () => {
        setSocketState("disconnected");
        if (!stopped) {
          retry = window.setTimeout(connect, 3000);
        }
      };
    }

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      socket?.close();
    };
  }, [session]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError(null);
    const form = event.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      const first = form.querySelector<HTMLInputElement>(":invalid");
      first?.focus();
      return;
    }
    setPending(true);
    const data = new FormData(form);
    try {
      const body = await api<{ username: string }>("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: String(data.get("username") ?? ""),
          password: String(data.get("password") ?? ""),
        }),
      });
      setUsername(body.username);
      setSession("authenticated");
      form.reset();
    } catch (error: unknown) {
      setLoginError(error instanceof Error ? error.message : "Sign-in failed");
      usernameRef.current?.focus();
    } finally {
      setPending(false);
    }
  }

  async function logout() {
    try {
      await api("/api/v1/auth/logout", { method: "POST" });
    } catch {
      // The cookie is cleared when the API is reachable. A failed call keeps the session.
    }
    clearCsrf();
    setOverview(null);
    setSocketHealth(null);
    setSession("anonymous");
  }

  async function setBot(action: "start" | "pause" | "stop") {
    const body = await api<Overview["bot"]>(`/api/v1/system/${action}`, { method: "POST" });
    setOverview((current) => (current ? { ...current, bot: body } : current));
  }

  const health = socketHealth ?? overview?.health ?? null;
  const announced = health?.status ?? "";

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6">
      <p className="sr-only" aria-live="polite">
        {announced ? `Overall status ${announced}` : ""}
      </p>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-2xl font-medium">ATLAS MEME AI</h1>
          <p className="text-sm text-muted-foreground">
            Phase 1 foundation. Paper only. Live signing and order submission are disabled.
          </p>
        </div>
        {session === "authenticated" ? (
          <div className="flex items-center gap-3">
            <p className="text-sm">{username}</p>
            <Button type="button" variant="outline" className="min-h-12" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        ) : null}
      </header>

      {session === "loading" ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}

      {session === "offline" ? (
        <Alert variant="destructive">
          <AlertTitle>API unreachable</AlertTitle>
          <AlertDescription>
            The dashboard could not reach {apiBase}. Start the backend and refresh this page.
          </AlertDescription>
        </Alert>
      ) : null}

      {session === "anonymous" ? (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>
              <h2 id={formId}>Sign in</h2>
            </CardTitle>
            <CardDescription>Private single-user dashboard.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              method="post"
              action={`${apiBase}/api/v1/auth/login`}
              aria-labelledby={formId}
              onSubmit={onSubmit}
              noValidate
            >
              <FieldGroup>
                <Field data-invalid={loginError ? true : undefined}>
                  <FieldLabel htmlFor="username">Username</FieldLabel>
                  <Input
                    ref={usernameRef}
                    id="username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="next"
                    required
                    minLength={1}
                    className="min-h-12"
                    aria-invalid={loginError ? true : undefined}
                    aria-describedby={loginError ? errorId : undefined}
                  />
                </Field>
                <Field data-invalid={loginError ? true : undefined}>
                  <FieldLabel htmlFor="password">Password</FieldLabel>
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    enterKeyHint="done"
                    required
                    minLength={8}
                    className="min-h-12"
                    aria-invalid={loginError ? true : undefined}
                    aria-describedby={loginError ? errorId : "password-hint"}
                  />
                  <FieldDescription id="password-hint">
                    At least 8 characters. This form never asks for a wallet key or seed phrase.
                  </FieldDescription>
                  {loginError ? <FieldError id={errorId}>{loginError}</FieldError> : null}
                </Field>
                <Button type="submit" className="min-h-12" disabled={pending}>
                  {pending ? "Signing in" : "Sign in"}
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {session === "authenticated" && !overview && !overviewError ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : null}

      {overviewError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load backend state</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span>{overviewError}</span>
            <Button
              type="button"
              variant="outline"
              className="min-h-12 w-fit"
              onClick={() => window.location.reload()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {overview && health ? (
        <div className="flex flex-col gap-6">
          <section className="flex flex-col gap-3" aria-label="Service health">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-heading text-lg font-medium">Backend</h2>
              <StatusBadge status={health.status} />
              <Badge variant="outline">phase {health.phase}</Badge>
              <Badge variant="outline">{health.version}</Badge>
              <Badge variant="outline">socket {socketState}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Execution mode {health.execution_mode}. Live trading{" "}
              {health.live_trading_enabled ? "enabled" : "disabled"}. REST{" "}
              {overview.health.time}. WebSocket {socketHealth?.time ?? "waiting"}.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <CheckCard title="Database" check={health.checks.database} />
              <CheckCard title="Redis" check={health.checks.redis} />
              <CheckCard title="Worker" check={health.checks.worker} />
            </div>
          </section>

          <section className="flex flex-col gap-3" aria-label="Bot control">
            <h2 className="font-heading text-lg font-medium">Bot control</h2>
            <Card>
              <CardHeader>
                <CardTitle>Stored state: {overview.bot.state}</CardTitle>
                <CardDescription>{overview.bot.detail}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button type="button" className="min-h-12" onClick={() => void setBot("start")}>
                  Start bot
                </Button>
                <Button type="button" variant="outline" className="min-h-12" onClick={() => void setBot("pause")}>
                  Pause bot
                </Button>
                <Button type="button" variant="outline" className="min-h-12" onClick={() => void setBot("stop")}>
                  Stop bot
                </Button>
              </CardContent>
            </Card>
          </section>

          <EmptyChart />

          <section className="flex flex-col gap-3" aria-label="Execution">
            <h2 className="font-heading text-lg font-medium">Execution</h2>
            <Card>
              <CardHeader>
                <CardTitle>Paper gate</CardTitle>
                <CardDescription>{overview.execution.detail}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Badge variant="outline">mode {overview.execution.mode}</Badge>
                <StatusBadge status={overview.execution.live_submission} />
                <span className="text-sm">live submission</span>
                <StatusBadge status={overview.execution.signing} />
                <span className="text-sm">signing</span>
                <StatusBadge status={overview.execution.paper_ledger} />
                <span className="text-sm">paper ledger</span>
              </CardContent>
            </Card>
          </section>

          <section className="flex flex-col gap-3" aria-label="Market regime">
            <h2 className="font-heading text-lg font-medium">Market regime</h2>
            {regime?.regime ? (
              <Card>
                <CardHeader>
                  <CardTitle>{regime.regime.regime}</CardTitle>
                  <CardDescription>{regime.regime.recommendation}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-1 text-sm">
                  {regime.regime.reasons.map((reason) => (
                    <p key={reason}>{reason}</p>
                  ))}
                  <p>
                    SOL return {regime.regime.sol_return ?? "unknown"}. Median liquidity{" "}
                    {regime.regime.median_liquidity_usd ?? "unknown"}.
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>No market regime yet</EmptyTitle>
                  <EmptyDescription>
                    The intelligence job has not stored a regime from collected prices.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="Signals">
            <h2 className="font-heading text-lg font-medium">Signals</h2>
            {signals.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>No signals scored yet</EmptyTitle>
                  <EmptyDescription>
                    Scoring waits for stored token observations. Missing social data stays out of the score.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <StatusTable
                caption="Signals"
                rows={signals.map((signal) => ({
                  id: signal.symbol ? `${signal.symbol} ${signal.mint}` : signal.mint ?? String(signal.id),
                  status: signal.action,
                  detail: [
                    signal.scores.score === null ? "no score" : `score ${signal.scores.score}`,
                    `confidence ${signal.scores.confidence}`,
                    signal.scores.reasons.join("; "),
                    signal.scores.factors
                      .map((factor) =>
                        factor.used ? `${factor.factor} ${factor.score}` : `${factor.factor} omitted`,
                      )
                      .join(", "),
                    signal.evidence?.unknown?.length
                      ? `unknown ${signal.evidence.unknown.join(", ")}`
                      : "no unknown safety fields",
                  ].join(" · "),
                }))}
              />
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="Wallets">
            <h2 className="font-heading text-lg font-medium">Wallets</h2>
            {wallets.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>No wallets observed yet</EmptyTitle>
                  <EmptyDescription>
                    Public RPC discovery stores a signer only when a recent pair transaction is readable.
                    Uncertain attribution is excluded from performance.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <StatusTable
                caption="Wallets"
                rows={wallets.map((wallet) => ({
                  id: wallet.address,
                  status: wallet.classification ?? "unclassified",
                  detail: wallet.metrics
                    ? `reliable ${wallet.metrics.reliable ? "yes" : "no"} · realized ${wallet.metrics.realized_pnl_usd ?? "none"} · excluded uncertain ${wallet.metrics.excluded_uncertain_events ?? 0}`
                    : "no performance row yet",
                }))}
              />
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="Collected tokens">
            <h2 className="font-heading text-lg font-medium">Collected tokens</h2>
            {tokens.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>No tokens collected yet</EmptyTitle>
                  <EmptyDescription>
                    The worker has not stored a DexScreener or Jupiter observation.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <StatusTable
                caption="Collected tokens"
                rows={tokens.map((token) => ({
                  id: token.symbol ? `${token.symbol} ${token.mint}` : token.mint,
                  status: token.quality,
                  detail: [
                    token.provider,
                    token.price_usd ? `$${token.price_usd}` : "no price",
                    token.liquidity_usd ? `liq ${token.liquidity_usd}` : "no liquidity",
                    token.observed_at ?? token.retrieved_at,
                  ].join(" · "),
                }))}
              />
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="Provider adapters">
            <h2 className="font-heading text-lg font-medium">Provider adapters</h2>
            <StatusTable caption="Provider adapters" rows={overview.providers} />
          </section>

          <section className="flex flex-col gap-3" aria-label="Modules">
            <h2 className="font-heading text-lg font-medium">Modules</h2>
            <StatusTable caption="Modules" rows={overview.modules} />
          </section>
        </div>
      ) : null}
    </main>
  );
}
