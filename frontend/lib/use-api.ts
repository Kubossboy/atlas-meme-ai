"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api } from "@/lib/api";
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
export function useApi<T>(path: string | null, intervalMs = 5000): Resource<T> {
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
    const timer = intervalMs > 0 ? window.setInterval(() => void load(), intervalMs) : 0;
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [path, intervalMs, tick]);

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
