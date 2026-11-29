export const apiBase =
  process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8741";

export const wsUrl =
  process.env.NEXT_PUBLIC_WS_URL ?? "ws://127.0.0.1:8741/api/v1/ws";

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

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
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
      const payload = (await response.json()) as { detail?: string };
      if (typeof payload.detail === "string") {
        detail = payload.detail;
      }
    } catch {
      detail = response.statusText;
    }
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as T;
}
