// Serves the embedded dashboard (src/assets.gen.js) with the same rules as a
// static host: "/x/" maps to x/index.html, "/x" redirects to "/x/", and
// unknown paths get 404.html.

import files from "./assets.gen.js";

type Entry = { type: string; text?: string; base64?: string };
const table = files as Record<string, Entry>;

function body(entry: Entry): BodyInit {
  if (entry.text !== undefined) return entry.text;
  const raw = atob(entry.base64 ?? "");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

export function serveAsset(request: Request): Response {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  let entry = table[path];
  if (!entry && !path.endsWith(".html") && table[`${path}/index.html`]) {
    return Response.redirect(`${url.origin}${url.pathname}/${url.search}`, 308);
  }
  if (!entry && table[`${path}.html`]) entry = table[`${path}.html`];
  const status = entry ? 200 : 404;
  entry ??= table["/404.html"] ?? { type: "text/plain", text: "Not found" };
  const cache = path.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate";
  return new Response(request.method === "HEAD" ? null : body(entry), {
    status,
    headers: { "content-type": entry.type, "cache-control": cache, ...HEADERS },
  });
}
