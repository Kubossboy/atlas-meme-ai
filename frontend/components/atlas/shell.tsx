"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FormEvent, ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionContext } from "@/components/atlas/session";
import { Status } from "@/components/atlas/ui";
import { ApiError, api, apiBase, browserMode, clearCsrf, socketUrl } from "@/lib/api";
import type { Health } from "@/lib/types";

export const NAV = [
  { href: "/", label: "Overview" },
  { href: "/tokens", label: "Token Scanner" },
  { href: "/wallets", label: "Smart Wallets" },
  { href: "/traders", label: "Trader Intelligence" },
  { href: "/social", label: "X Intelligence" },
  { href: "/decisions", label: "AI Decision Engine" },
  { href: "/trades", label: "Live Paper Trades" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/performance", label: "Performance" },
  { href: "/strategies", label: "Strategy Lab" },
  { href: "/logs", label: "Activity Logs" },
  { href: "/settings", label: "Settings" },
] as const;

type SessionState = "loading" | "anonymous" | "authenticated" | "offline";

function useHealthSocket(enabled: boolean): { health: Health | null; socket: string } {
  const [health, setHealth] = useState<Health | null>(null);
  const [socket, setSocket] = useState("disconnected");

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (browserMode) {
      // No server: run the engine in this tab and read its health like the API.
      let stopped = false;
      const poll = async () => {
        const { startRunner } = await import("@/lib/local/runner");
        startRunner();
        try {
          const status = await api<{ health: Health }>("/api/v1/system/status");
          if (!stopped) {
            setHealth(status.health);
            setSocket("browser engine");
          }
        } catch {
          // keep the last health
        }
      };
      void poll();
      const timer = window.setInterval(() => void poll(), 5000);
      return () => {
        stopped = true;
        window.clearInterval(timer);
      };
    }
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry = 0;
    function connect() {
      if (stopped) {
        return;
      }
      setSocket("connecting");
      ws = new WebSocket(socketUrl());
      ws.onopen = () => setSocket("connected");
      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as Health & { status?: string };
          if (message.checks) {
            setHealth(message);
          } else if (message.channel && message.status === "event") {
            // Pages listening on this channel refresh from the REST API.
            window.dispatchEvent(new CustomEvent(`atlas:${message.channel}`));
          }
        } catch {
          // Ignore malformed frames.
        }
      };
      ws.onclose = () => {
        setSocket("disconnected");
        if (!stopped) {
          retry = window.setTimeout(connect, 3000);
        }
      };
    }
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      ws?.close();
    };
  }, [enabled]);

  return { health, socket };
}

function LoginForm({ onSignedIn }: { onSignedIn: (username: string) => void }) {
  const formId = useId();
  const errorId = useId();
  const usernameRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = event.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      form.querySelector<HTMLInputElement>(":invalid")?.focus();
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
      form.reset();
      onSignedIn(body.username);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      usernameRef.current?.focus();
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="mx-auto mt-16 w-full max-w-md">
      <CardHeader>
        <CardTitle>
          <h1 id={formId}>Sign in to ATLAS MEME AI</h1>
        </CardTitle>
        <CardDescription>Private single-user console. Paper trading only.</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action={`${apiBase}/api/v1/auth/login`} aria-labelledby={formId} onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <Field data-invalid={error ? true : undefined}>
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
                required
                className="min-h-11"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
              />
            </Field>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                minLength={8}
                className="min-h-11"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : "password-hint"}
              />
              <FieldDescription id="password-hint">
                At least 8 characters. This form never asks for a wallet key or seed phrase.
              </FieldDescription>
              {error ? <FieldError id={errorId}>{error}</FieldError> : null}
            </Field>
            <Button type="submit" className="min-h-11" disabled={pending}>
              {pending ? "Signing in" : "Sign in"}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<SessionState>("loading");
  const [username, setUsername] = useState("");
  const { health, socket } = useHealthSocket(session === "authenticated");

  useEffect(() => {
    let cancelled = false;
    api<{ username: string }>("/api/v1/auth/session")
      .then((body) => {
        if (!cancelled) {
          setUsername(body.username);
          setSession("authenticated");
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSession(err instanceof ApiError && err.status === 401 ? "anonymous" : "offline");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signedOut = useCallback(() => {
    clearCsrf();
    setSession("anonymous");
  }, []);
  const value = useMemo(() => ({ username, signedOut }), [username, signedOut]);

  async function logout() {
    try {
      await api("/api/v1/auth/logout", { method: "POST" });
    } catch {
      // A failed call keeps the server session; the UI still signs out locally.
    }
    signedOut();
  }

  if (session === "loading") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-6" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (session === "offline") {
    return (
      <div className="mx-auto w-full max-w-xl p-6">
        <Alert variant="destructive">
          <AlertTitle>API unreachable</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>The dashboard could not reach {apiBase || "this site"}. Start the backend, then retry.</span>
            <Button type="button" variant="outline" className="w-fit" onClick={() => window.location.reload()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (session === "anonymous") {
    return (
      <main className="px-4">
        <LoginForm
          onSignedIn={(name) => {
            setUsername(name);
            setSession("authenticated");
          }}
        />
      </main>
    );
  }

  return (
    <SessionContext.Provider value={value}>
      <div className="flex min-h-screen flex-col lg:flex-row">
        <aside className="border-b border-sidebar-border bg-sidebar lg:sticky lg:top-0 lg:h-screen lg:w-56 lg:shrink-0 lg:border-r lg:border-b-0">
          <div className="flex items-center justify-between gap-2 px-4 py-3">
            <Link href="/" className="font-mono text-sm font-semibold tracking-widest text-sidebar-foreground">
              ATLAS<span className="text-gain"> MEME AI</span>
            </Link>
            <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
              paper
            </span>
          </div>
          <nav aria-label="Pages" className="overflow-x-auto px-2 pb-2 lg:overflow-visible">
            <ul className="flex gap-1 lg:flex-col">
              {NAV.map((item) => {
                const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <li key={item.href} className="shrink-0">
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`block rounded-md px-3 py-2 text-sm whitespace-nowrap transition-colors ${
                        active
                          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                      }`}
                    >
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground lg:px-6">
            <div className="flex flex-wrap items-center gap-2" aria-live="polite">
              <span>{browserMode ? "Engine" : "Backend"}</span>
              <Status value={health?.status ?? "connecting"} />
              {health && browserMode ? (
                <>
                  <span>last pass {health.checks.worker.age_seconds ?? "—"} s ago</span>
                  <span className="font-mono">{health.execution_mode} · live trading off</span>
                </>
              ) : null}
              {health && !browserMode ? (
                <>
                  <span>db</span>
                  <Status value={health.checks.database.status} />
                  <span>redis</span>
                  <Status value={health.checks.redis.status} />
                  <span>worker</span>
                  <Status value={health.checks.worker.status} />
                  <span className="font-mono">{health.execution_mode} · live trading off</span>
                </>
              ) : null}
              {browserMode ? null : <span>socket {socket}</span>}
            </div>
            <div className="flex items-center gap-2">
              <span>{username}</span>
              {browserMode ? null : (
                <Button type="button" size="sm" variant="outline" onClick={() => void logout()}>
                  Sign out
                </Button>
              )}
            </div>
          </div>
          {browserMode ? (
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground lg:px-6">
              Browser mode: the paper bot runs every minute while this page is open, and the account is stored in this
              browser only. Back it up in Settings. Paper only; nothing is ever signed or sent.
            </p>
          ) : null}
          <main className="flex w-full max-w-[1400px] flex-col gap-6 px-4 py-5 lg:px-6">{children}</main>
        </div>
      </div>
    </SessionContext.Provider>
  );
}
