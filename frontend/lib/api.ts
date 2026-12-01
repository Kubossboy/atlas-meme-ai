// An empty NEXT_PUBLIC_API_URL means "same origin": the dashboard and the API
// sit behind one proxy or Cloudflare Tunnel, so the address can change (for
// example a trycloudflare.com URL) without rebuilding the dashboard.
const configuredApi = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8741";
const configuredWs = process.env.NEXT_PUBLIC_WS_URL ?? "ws://127.0.0.1:8741/api/v1/ws";

export const apiBase = configuredApi.replace(/\/$/, "");

export function socketUrl(): string {
  if (configuredWs) {
    return configuredWs;
  }
  if (typeof window === "undefined") {
    return "";
  }
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/api/v1/ws`;
}

let csrfToken: string | null = null;

export function clearCsrf(): void {
  csrfToken = null;
}

async function ensureCsrf(): Promise<string> {
  if (csrfToken) {
    return csrfToken;
  }
  const response = await fetch(`${apiBase}/api/v1/auth/csrf`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new ApiError(response.status, "Could not start a secure session.");
  }
  const body = (await response.json()) as { csrf_token?: string };
  if (!body.csrf_token) {
    throw new ApiError(response.status, "Could not start a secure session.");
  }
  csrfToken = body.csrf_token;
  return csrfToken;
}

type FieldProblem = { field?: string; message?: string; loc?: unknown[]; msg?: string };

/** FastAPI sends a string, or a list of field problems for 422 responses. */
function describeDetail(detail: unknown): string | null {
  if (typeof detail === "string") {
    return detail;
  }
  if (Array.isArray(detail)) {
    const parts = detail.map((item: FieldProblem) => {
      const field =
        item.field ??
        (Array.isArray(item.loc) ? item.loc.filter((part) => part !== "body").join(".") : "");
      const message = (item.message ?? item.msg ?? "invalid").replace(/^Value error, /, "");
      return field ? `${field}: ${message}` : message;
    });
    return parts.join("; ");
  }
  return null;
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Browser mode: the dashboard runs the engine itself (GitHub Pages, no server). */
export const browserMode = process.env.NEXT_PUBLIC_ATLAS_MODE === "browser";
/** Cloud mode: a static dashboard served by the Cloudflare Worker in cloud/, same origin, no WebSocket. */
export const cloudMode = process.env.NEXT_PUBLIC_ATLAS_MODE === "cloud";
/** Both static modes poll instead of opening a WebSocket. */
export const staticMode = browserMode || cloudMode;

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (browserMode) {
    const { LocalApiError, localApi } = await import("./local/server");
    try {
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      return (await localApi(method, path, body)) as T;
    } catch (error) {
      if (error instanceof LocalApiError) throw new ApiError(error.status, error.message);
      throw new ApiError(0, error instanceof Error ? error.message : "Browser engine failed.");
    }
  }
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD") {
    headers.set("X-CSRF-Token", await ensureCsrf());
  }
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      credentials: "include",
      headers,
    });
  } catch {
    throw new ApiError(0, "The API is unreachable.");
  }
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const payload = (await response.json()) as { detail?: unknown };
      detail = describeDetail(payload.detail) ?? detail;
    } catch {
      detail = response.statusText;
    }
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as T;
}
