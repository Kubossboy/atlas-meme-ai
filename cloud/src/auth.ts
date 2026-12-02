// Owner sign-in for the cloud dashboard. Everyone can read; only the owner,
// signed in with ATLAS_ADMIN_PASSWORD, can change anything. Sessions are
// HMAC-signed cookies (HttpOnly, Secure, SameSite=Strict); state-changing
// requests also need a double-submit CSRF token. Changing the password ends
// every session.

const encoder = new TextEncoder();
export const SESSION_COOKIE = "atlas_session";
export const CSRF_COOKIE = "atlas_csrf";
export const SESSION_DAYS = 30;

async function hmacKey(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(`atlas-session:${password}`), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

function fromHex(value: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/.test(value) || value.length % 2) return null;
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function signSession(password: string, now = Date.now()): Promise<string> {
  const expires = now + SESSION_DAYS * 86400_000;
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(password), encoder.encode(`owner.${expires}`));
  return `${expires}.${hex(mac)}`;
}

export async function verifySession(password: string | undefined, token: string | null, now = Date.now()): Promise<boolean> {
  if (!password || !token) return false;
  const [expires, mac] = token.split(".");
  const bytes = fromHex(mac ?? "");
  if (!bytes || !/^\d+$/.test(expires ?? "") || Number(expires) < now) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(password), bytes, encoder.encode(`owner.${expires}`));
}

/** Constant-time password check (compares HMACs, not the strings). */
export async function passwordMatches(expected: string | undefined, given: string): Promise<boolean> {
  if (!expected || !given) return false;
  const key = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const [a, b] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(expected)),
    crypto.subtle.sign("HMAC", key, encoder.encode(given)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export function randomToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(24)).buffer);
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

export function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}
