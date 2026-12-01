// End-to-end dashboard tests (spec section 17) in a real Chromium.
//
// Needs a running API and dashboard against a database seeded with
// `python -m tests.e2e_seed` (one fixture token, a BUY signal, one open
// paper position). Run: `npm run e2e`. Set E2E_BASE_URL / E2E_API_URL to
// point elsewhere. The CI job "e2e" runs this against a fresh stack.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:43123";
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8741";
const USER = process.env.E2E_USERNAME ?? "atlas";
const PASSWORD = process.env.E2E_PASSWORD ?? "atlas-local-dev";
const FIXTURE_MINT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";

const PAGES = [
  ["/", "Overview"],
  ["/tokens", "Token Scanner"],
  ["/wallets", "Smart Wallets"],
  ["/traders", "Trader Intelligence"],
  ["/social", "X Intelligence"],
  ["/decisions", "AI Decision Engine"],
  ["/trades", "Live Paper Trades"],
  ["/portfolio", "Portfolio"],
  ["/performance", "Performance Analytics"],
  ["/strategies", "Strategy Lab"],
  ["/logs", "Activity Logs"],
  ["/settings", "Settings"],
];

let browser;
let context;
let page;
const pageErrors = [];

/** Read backend state with the signed-in browser session. */
async function apiGet(path) {
  const response = await context.request.get(`${API}${path}`);
  assert.equal(response.status(), 200, `${path} returned ${response.status()}`);
  return response.json();
}

async function signIn(password) {
  await page.goto(BASE);
  await page.fill("#username", USER);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
}

before(async () => {
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(`${page.url()}: ${error.message}`));
});

after(async () => {
  await browser?.close();
});

describe("authentication", () => {
  test("rejects a wrong password", async () => {
    await signIn("wrong-password-123");
    await page.getByText("invalid username or password").waitFor({ timeout: 10000 });
  });

  test("signs in and shows the overview", async () => {
    await signIn(PASSWORD);
    await page.getByRole("heading", { name: "Overview", level: 1 }).waitFor({ timeout: 15000 });
    const session = await apiGet("/api/v1/auth/session");
    assert.equal(session.username, USER);
  });
});

describe("dashboard", () => {
  test("every page loads from the API without errors", async () => {
    for (const [path, title] of PAGES) {
      await page.goto(`${BASE}${path}`);
      await page.getByRole("heading", { name: title, level: 1 }).waitFor({ timeout: 15000 });
      await page.waitForLoadState("networkidle");
      assert.equal(await page.getByText("Could not load").count(), 0, `${path} failed to load data`);
    }
    assert.deepEqual(pageErrors, []);
  });

  test("token discovery and signal generation are visible", async () => {
    await page.goto(`${BASE}/tokens`);
    const row = page.getByRole("row").filter({ hasText: FIXTURE_MINT.slice(0, 4) });
    await row.waitFor({ timeout: 15000 });
    assert.match(await row.textContent(), /BUY/);
    await page.goto(`${BASE}/decisions`);
    await page.getByRole("button", { name: "BUY", exact: true }).click();
    await page.getByRole("row").filter({ hasText: "TEST" }).first().waitFor({ timeout: 10000 });
  });

  test("the paper order and open position are listed", async () => {
    const orders = await apiGet("/api/v1/paper/orders");
    assert.ok(orders.items.some((order) => order.side === "buy" && order.status === "filled"));
    await page.goto(`${BASE}/trades`);
    await page.getByRole("button", { name: "Close", exact: true }).first().waitFor({ timeout: 15000 });
  });
});

describe("controls change backend state", () => {
  test("bot pause, stop, and start", async () => {
    await page.goto(`${BASE}/settings`);
    await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
    for (const [button, state] of [
      [/^Pause/, "paused"],
      ["Stop", "stopped"],
    ]) {
      await page.getByRole("button", { name: button, exact: typeof button === "string" }).first().click();
      await page.waitForTimeout(800);
      assert.equal((await apiGet("/api/v1/system/status")).bot.state, state);
    }
    await page.getByRole("button", { name: "Start", exact: true }).first().click();
    await page.waitForTimeout(800);
    assert.equal((await apiGet("/api/v1/system/status")).bot.state, "running");
  });

  test("risk settings save and invalid values are rejected", async () => {
    await page.goto(`${BASE}/settings`);
    await page.locator("#max_open_positions").waitFor();
    await page.fill("#max_open_positions", "4");
    await page.getByRole("button", { name: "Save risk settings" }).click();
    await page.getByText(/Saved 1 setting/).waitFor({ timeout: 10000 });
    assert.equal((await apiGet("/api/v1/paper/settings")).settings.max_open_positions, 4);

    await page.fill("#risk_per_trade_pct", "5");
    await page.getByRole("button", { name: "Save risk settings" }).click();
    await page.getByText(/cannot exceed max_risk_per_trade_pct/).waitFor({ timeout: 10000 });
    assert.equal((await apiGet("/api/v1/paper/settings")).settings.risk_per_trade_pct, "0.01");
  });

  test("closing a position updates trades and the portfolio", async () => {
    const before = await apiGet("/api/v1/portfolio");
    assert.equal(before.open_positions, 1);
    await page.goto(`${BASE}/trades`);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Close", exact: true }).first().click();
    await page.getByText("No open paper positions").waitFor({ timeout: 15000 });

    const closed = await apiGet("/api/v1/positions?status=closed");
    assert.equal(closed.items[0].exit_reason, "manual");
    const trades = await apiGet("/api/v1/trades");
    assert.deepEqual(trades.items.map((trade) => trade.side).sort(), ["buy", "sell"]);
    const portfolio = await apiGet("/api/v1/portfolio");
    assert.equal(portfolio.open_positions, 0);
    assert.equal(Number(portfolio.positions_value), 0);
    assert.equal(Number(portfolio.equity), Number(portfolio.cash));
    assert.ok(Number(portfolio.fees) > 0);

    await page.goto(`${BASE}/performance`);
    await page.getByText("1 closed trades").waitFor({ timeout: 15000 });
  });

  test("live order submission stays refused", async () => {
    const csrf = (await apiGet("/api/v1/auth/csrf")).csrf_token;
    const response = await context.request.post(`${API}/api/v1/execution/orders`, {
      headers: { "X-CSRF-Token": csrf },
      data: { symbol: "TEST", side: "buy" },
    });
    assert.equal(response.status(), 403);
  });
});

describe("mobile layout", () => {
  test("no horizontal scroll at 390 px", async () => {
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      storageState: await context.storageState(),
    });
    const phone = await mobile.newPage();
    for (const [path, title] of PAGES) {
      await phone.goto(`${BASE}${path}`);
      await phone.getByRole("heading", { name: title, level: 1 }).waitFor({ timeout: 15000 });
      await phone.waitForLoadState("networkidle");
      const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${path} overflows by ${overflow}px`);
    }
    await mobile.close();
  });
});
