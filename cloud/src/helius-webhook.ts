// Helius webhook management for the cloud engine. One "raw" webhook watches
// the wallet watchlist and posts each of their transactions to this Worker,
// so watched-wallet buys arrive within seconds instead of on the 3-minute poll.
// The webhook's auth header is a random secret kept in Durable Object storage
// (outside the exported state) and checked on every delivery. Read-only:
// nothing here signs or sends a transaction.

const API_HOSTS = ["https://api-mainnet.helius-rpc.com", "https://api.helius.xyz"];

export type WebhookRecord = { id: string; auth: string; host: string; url: string };

async function call(host: string, path: string, key: string, method: string, body?: unknown): Promise<Response> {
  return fetch(`${host}/v0/webhooks${path}?api-key=${encodeURIComponent(key)}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function failure(response: Response): Promise<Error> {
  const text = (await response.text().catch(() => "")).slice(0, 200).replace(/api-key=[^&\s"]+/g, "api-key=***");
  if (response.status === 401 || response.status === 403) return new Error("Helius rejected the API key for webhooks");
  return new Error(`Helius webhook HTTP ${response.status}${text ? `: ${text}` : ""}`);
}

function body(url: string, auth: string, wallets: string[]) {
  return {
    webhookURL: url,
    transactionTypes: ["ANY"],
    accountAddresses: wallets,
    webhookType: "raw",
    txnStatus: "success",
    authHeader: auth,
  };
}

/** Creates the webhook on the first Helius API host that answers. */
export async function createWebhook(key: string, url: string, auth: string, wallets: string[]): Promise<WebhookRecord> {
  let last: Error = new Error("Helius webhook API did not answer");
  for (const host of API_HOSTS) {
    try {
      const response = await call(host, "", key, "POST", body(url, auth, wallets));
      if (!response.ok) {
        last = await failure(response);
        if (response.status === 404) continue;
        throw last;
      }
      const data = (await response.json()) as { webhookID?: string; webhookId?: string; id?: string };
      const id = data.webhookID ?? data.webhookId ?? data.id;
      if (!id) throw new Error("Helius did not return a webhook ID");
      return { id, auth, host, url };
    } catch (error) {
      last = error instanceof Error ? error : last;
      if (/rejected|webhook ID/.test(last.message)) throw last;
    }
  }
  throw last;
}

/** Replaces the watched addresses (Helius edits take the full body). */
export async function updateWebhook(key: string, record: WebhookRecord, wallets: string[]): Promise<void> {
  const response = await call(record.host, `/${encodeURIComponent(record.id)}`, key, "PUT", body(record.url, record.auth, wallets));
  if (!response.ok) throw await failure(response);
}

export async function deleteWebhook(key: string, record: WebhookRecord): Promise<void> {
  const response = await call(record.host, `/${encodeURIComponent(record.id)}`, key, "DELETE");
  if (!response.ok && response.status !== 404) throw await failure(response);
}
