"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api, cloudMode } from "@/lib/api";
import { useSession } from "@/components/atlas/session";

export type Resource<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
};

/**
 * Poll a GET endpoint. Data always comes from the backend; nothing is
 * cached across sign-out. A 401 signs the dashboard out.
 */
export type Channel = "tokens" | "wallets" | "social" | "signals" | "paper_trades" | "portfolio";

/**
 * The cloud engine changes state every 15 s at most, and the free plan counts
 * each request, so cloud mode never polls faster than this.
 */
const CLOUD_MIN_INTERVAL_MS = 15000;

export function useApi<T>(path: string | null, requestedMs = 5000, channels: Channel[] = []): Resource<T> {
  const intervalMs = cloudMode && requestedMs > 0 ? Math.max(requestedMs, CLOUD_MIN_INTERVAL_MS) : requestedMs;
  const { signedOut } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [tick, setTick] = useState(0);
  const signedOutRef = useRef(signedOut);

  useEffect(() => {
    signedOutRef.current = signedOut;
  }, [signedOut]);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (path === null) {
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        const body = await api<T>(path as string);
        if (!cancelled) {
          setData(body);
          setError(null);
        }
      } catch (err: unknown) {
        if (cancelled) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          signedOutRef.current();
          return;
        }
        setError(err instanceof Error ? err.message : "Request failed");
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void load();
    // A hidden tab (another app, a locked phone) does not poll; it refreshes when shown again.
    const timer = intervalMs > 0 ? window.setInterval(() => document.hidden || void load(), intervalMs) : 0;
    const onVisible = () => {
      if (!document.hidden && intervalMs > 0) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [path, intervalMs, tick]);

  const channelKey = channels.join(",");
  useEffect(() => {
    if (path === null || !channelKey) {
      return;
    }
    // WebSocket events arrive in bursts; refresh once per burst.
    let timer = 0;
    const onEvent = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setTick((value) => value + 1), 250);
    };
    const names = channelKey.split(",").map((name) => `atlas:${name}`);
    names.forEach((name) => window.addEventListener(name, onEvent));
    return () => {
      window.clearTimeout(timer);
      names.forEach((name) => window.removeEventListener(name, onEvent));
    };
  }, [path, channelKey]);

  return { data, error, loading, reload };
}

/** Run a state-changing call, then refresh. Returns an error message or null. */
export async function mutate(path: string, init: RequestInit): Promise<string | null> {
  try {
    await api(path, init);
    return null;
  } catch (err: unknown) {
    return err instanceof Error ? err.message : "Request failed";
  }
}
