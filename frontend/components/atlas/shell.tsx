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
import {
  ArrowLeftRight,
  BrainCircuit,
  ChartLine,
  Ellipsis,
  FlaskConical,
  LayoutDashboard,
  MessageCircle,
  PieChart,
  Radar,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  Wallet,
  X as Close,
  type LucideIcon,
} from "lucide-react";
import { ApiError, api, apiBase, browserMode, clearCsrf, cloudMode, socketUrl, staticMode } from "@/lib/api";
import type { Health } from "@/lib/types";

type NavItem = { href: string; label: string; icon: LucideIcon; short: string };

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Trading",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard, short: "Home" },
      { href: "/trades", label: "Live Paper Trades", icon: ArrowLeftRight, short: "Trades" },
      { href: "/portfolio", label: "Portfolio", icon: PieChart, short: "Portfolio" },
      { href: "/performance", label: "Performance", icon: ChartLine, short: "Stats" },
    ],
  },
  {
    label: "Markets",
    items: [
      { href: "/tokens", label: "Token Scanner", icon: Radar, short: "Scanner" },
      { href: "/decisions", label: "AI Decision Engine", icon: BrainCircuit, short: "Signals" },
      { href: "/wallets", label: "Smart Wallets", icon: Wallet, short: "Wallets" },
      { href: "/traders", label: "Trader Intelligence", icon: Users, short: "Traders" },
      { href: "/social", label: "X Intelligence", icon: MessageCircle, short: "X" },
    ],
  },
  {
    label: "System",
    items: [
      { href: "/strategies", label: "Strategy Lab", icon: FlaskConical, short: "Strategy" },
      { href: "/logs", label: "Activity Logs", icon: ScrollText, short: "Logs" },
      { href: "/settings", label: "Settings", icon: Settings, short: "Settings" },
    ],
  },
];

export const NAV: NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

/** The mobile tab bar shows these; the rest live behind "More". */
const MOBILE_TABS = ["/", "/tokens", "/trades", "/portfolio"];

type SessionState = "loading" | "anonymous" | "authenticated" | "offline";

function useHealthSocket(enabled: boolean): { health: Health | null; socket: string } {
  const [health, setHealth] = useState<Health | null>(null);
  const [socket, setSocket] = useState("disconnected");

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (staticMode) {
      // Browser mode runs the engine in this tab; cloud mode polls the Worker.
      // Either way, read health like the API and refresh pages after each pass.
      let stopped = false;
      let lastPass: string | null | undefined;
      const poll = async () => {
        if (browserMode) {
          const { startRunner } = await import("@/lib/local/runner");
          startRunner();
        }
        try {
          const status = await api<{ health: Health }>("/api/v1/system/status");
          if (!stopped) {
            setHealth(status.health);
            setSocket(browserMode ? "browser engine" : "cloud engine");
            const pass = status.health.checks.worker.last_heartbeat;
            if (cloudMode && lastPass !== undefined && pass !== lastPass) {
              for (const channel of ["tokens", "signals", "paper_trades", "portfolio", "wallets"]) {
                window.dispatchEvent(new CustomEvent(`atlas:${channel}`));
              }
            }
            lastPass = pass ?? null;
          }
        } catch {
          // keep the last health
        }
      };
      void poll();
      const timer = window.setInterval(() => void poll(), browserMode ? 5000 : 15000);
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

function LoginForm({ onSignedIn, onCancel }: { onSignedIn: (username: string) => void; onCancel?: () => void }) {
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
          username: cloudMode ? "owner" : String(data.get("username") ?? ""),
          password: String(data.get("password") ?? ""),
        }),
      });
      form.reset();
      onSignedIn(body.username);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      (cloudMode ? form.querySelector<HTMLInputElement>("#password") : usernameRef.current)?.focus();
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="mx-auto mt-16 w-full max-w-md">
      <CardHeader>
        <CardTitle>
          <h1 id={formId}>{cloudMode ? "Owner sign-in" : "Sign in to ATLAS MEME AI"}</h1>
        </CardTitle>
        <CardDescription>
          {cloudMode ? "Everyone can watch. Sign in with the owner password to change settings. Paper trading only." : "Private single-user console. Paper trading only."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action={`${apiBase}/api/v1/auth/login`} aria-labelledby={formId} onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <Field data-invalid={error ? true : undefined} hidden={cloudMode}>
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
                required={!cloudMode}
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
            {onCancel ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>
                Cancel
              </Button>
            ) : null}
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
  const [owner, setOwner] = useState(!cloudMode);
  const [signInOpen, setSignInOpen] = useState(false);
  const { health, socket } = useHealthSocket(session === "authenticated");
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<{ username: string; owner?: boolean }>("/api/v1/auth/session")
      .then((body) => {
        if (!cancelled) {
          setUsername(body.username);
          setOwner(body.owner ?? true);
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
    if (cloudMode) {
      // viewers keep reading; only the owner session ends
      setOwner(false);
      setUsername("viewer");
      return;
    }
    setSession("anonymous");
  }, []);
  const requestSignIn = useCallback(() => setSignInOpen(true), []);
  const value = useMemo(() => ({ username, signedOut, owner, requestSignIn }), [username, signedOut, owner, requestSignIn]);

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

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const current = NAV.find((item) => isActive(item.href));
  const engineAge = health?.checks.worker.age_seconds;

  return (
    <SessionContext.Provider value={value}>
      <div className="flex min-h-screen bg-background">
        {/* Desktop sidebar */}
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar lg:flex">
          <Link href="/" className="flex items-center gap-2.5 px-5 py-5">
            <Logo />
            <span className="flex flex-col leading-tight">
              <span className="text-sm font-semibold tracking-wide text-sidebar-foreground">ATLAS</span>
              <span className="text-[11px] text-muted-foreground">Meme AI · paper</span>
            </span>
          </Link>
          <nav aria-label="Pages" className="flex-1 overflow-y-auto px-3">
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className="mb-4">
                <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">{group.label}</p>
                <ul className="flex flex-col gap-0.5">
                  {group.items.map((item) => {
                    const active = isActive(item.href);
                    const Icon = item.icon;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                            active
                              ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                          }`}
                        >
                          <Icon className={`size-4 ${active ? "text-gain" : ""}`} aria-hidden />
                          {item.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
          <div className="m-3 flex flex-col gap-2 rounded-xl border border-sidebar-border bg-card p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{staticMode ? "Engine" : "Backend"}</span>
              <Status value={health?.status ?? "connecting"} pulse={health?.status === "ok"} />
            </div>
            <p className="text-muted-foreground">
              {staticMode
                ? engineAge == null
                  ? "Waiting for the first pass…"
                  : `Last pass ${engineAge} s ago · every 60 s`
                : health
                  ? `db ${health.checks.database.status} · worker ${health.checks.worker.status}`
                  : "Connecting…"}
            </p>
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <ShieldCheck className="size-3.5 text-gain" aria-hidden />
              Paper only · live trading off
            </p>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top bar */}
          <div className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-background/85 px-4 py-2.5 backdrop-blur lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link href="/" className="lg:hidden" aria-label="ATLAS overview">
                <Logo />
              </Link>
              <span className="truncate text-sm font-medium">{current?.label ?? "ATLAS"}</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
              <span className="hidden sm:inline">
                {browserMode ? "Browser engine" : cloudMode ? "Cloud engine" : socket === "connected" ? "Live" : `Socket ${socket}`}
              </span>
              <Status value={health?.status ?? "connecting"} pulse={health?.status === "ok"} />
              <span className="hidden max-w-32 truncate md:inline">{username}</span>
              {browserMode ? null : cloudMode && !owner ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setSignInOpen(true)}>
                  Owner sign-in
                </Button>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => void logout()}>
                  Sign out
                </Button>
              )}
            </div>
          </div>
          {browserMode ? (
            <p className="border-b border-border bg-surface-2 px-4 py-2 text-xs text-muted-foreground lg:px-8">
              Browser mode: the paper bot runs every minute while this page is open, and the account is stored in this
              browser only. Back it up in Settings. Paper only; nothing is ever signed or sent.
              {process.env.NEXT_PUBLIC_CLOUD_URL ? (
                <>
                  {" "}
                  The shared version that runs nonstop is at{" "}
                  <a href={process.env.NEXT_PUBLIC_CLOUD_URL} className="font-medium text-foreground underline underline-offset-2">
                    {process.env.NEXT_PUBLIC_CLOUD_URL.replace(/^https:\/\//, "")}
                  </a>
                  .
                </>
              ) : null}
            </p>
          ) : null}
          {cloudMode ? (
            <p className="border-b border-border bg-surface-2 px-4 py-2 text-xs text-muted-foreground lg:px-8">
              <span className="sm:hidden">Shared paper account · runs 24/7 · {owner ? "owner" : "view only"} · nothing is signed or sent</span>
              <span className="max-sm:hidden">
                Shared paper account on Cloudflare: the bot runs every minute, also when nobody has the page open, and everyone
                sees the same account. {owner ? "You are signed in as the owner." : "Only the owner can change settings."} Paper
                only; nothing is ever signed or sent.
              </span>
            </p>
          ) : null}
          <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-4 pt-6 pb-28 lg:px-8 lg:pb-10">{children}</main>
        </div>

        {/* Mobile tab bar */}
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-sidebar/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
          <ul className="grid grid-cols-5">
            {MOBILE_TABS.map((href) => {
              const item = NAV.find((x) => x.href === href)!;
              const Icon = item.icon;
              const active = isActive(href);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`flex flex-col items-center gap-1 py-2.5 text-[11px] ${active ? "text-foreground" : "text-muted-foreground"}`}
                  >
                    <Icon className={`size-5 ${active ? "text-gain" : ""}`} aria-hidden />
                    {item.short}
                  </Link>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-expanded={moreOpen}
                className={`flex w-full flex-col items-center gap-1 py-2.5 text-[11px] ${
                  current && !MOBILE_TABS.includes(current.href) ? "text-foreground" : "text-muted-foreground"
                }`}
              >
                <Ellipsis className="size-5" aria-hidden />
                More
              </button>
            </li>
          </ul>
        </nav>
        {signInOpen ? (
          <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 px-4" role="dialog" aria-modal="true" aria-label="Owner sign-in">
            <LoginForm
              onCancel={() => setSignInOpen(false)}
              onSignedIn={(name) => {
                setUsername(name);
                setOwner(true);
                setSignInOpen(false);
                clearCsrf();
              }}
            />
          </div>
        ) : null}
        {moreOpen ? (
          <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/60 lg:hidden" onClick={() => setMoreOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="All pages"
              className="rounded-t-2xl border-t border-border bg-sidebar p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold">All pages</p>
                <button type="button" onClick={() => setMoreOpen(false)} className="rounded-lg p-2 text-muted-foreground" aria-label="Close">
                  <Close className="size-5" aria-hidden />
                </button>
              </div>
              <ul className="grid grid-cols-3 gap-2">
                {NAV.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item.href);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMoreOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-center text-xs ${
                          active ? "border-gain/40 bg-sidebar-accent text-foreground" : "border-border text-muted-foreground"
                        }`}
                      >
                        <Icon className="size-5" aria-hidden />
                        {item.short}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ) : null}
      </div>
    </SessionContext.Provider>
  );
}

function Logo() {
  return (
    <span className="flex size-8 items-center justify-center rounded-lg border border-gain/30 bg-gain/10" aria-hidden>
      <svg viewBox="0 0 24 24" className="size-4.5 text-gain" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 20 12 4l8 16" />
        <path d="M8.5 14h7" stroke="#e9edf2" />
      </svg>
    </span>
  );
}
