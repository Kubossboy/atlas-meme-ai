// ATLAS Lite app: runs the paper bot every minute while the page is open and
// keeps the account in this browser's localStorage. All provider text is
// rendered with textContent, never as HTML.

import { fetchMarket } from "./data.js";
import { DEFAULTS, closePosition, newState, portfolio, runCycle, validateConfig } from "./engine.js";

const STORAGE_KEY = "atlas-lite-v1";
const CYCLE_MS = 60_000;

let state = load();
let lastMarket = null;
let providers = {};
let lastRunAt = null;
let lastError = null;
let busy = false;

// ------------------------------------------------------------------ storage

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 1) {
        parsed.config = { ...DEFAULTS, ...parsed.config };
        return parsed;
      }
    }
  } catch {
    // storage blocked or corrupt: start fresh in memory
  }
  return newState();
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    lastError = "účet nejde uložit (prohlížeč blokuje úložiště)";
  }
}

// --------------------------------------------------------------- formatting

const usdFmt = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "USD" });
const money = (x) => (x == null || !Number.isFinite(x) ? "—" : usdFmt.format(x));
const signed = (x) => (x == null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${usdFmt.format(Math.abs(x))}`);
const pct = (x, d = 1) =>
  x == null || !Number.isFinite(x) ? "—" : `${(x * 100).toLocaleString("cs-CZ", { minimumFractionDigits: d, maximumFractionDigits: d })} %`;
const tone = (x) => (x > 0 ? "gain" : x < 0 ? "loss" : "");
const compact = (x) =>
  x == null ? "—" : new Intl.NumberFormat("cs-CZ", { notation: "compact", maximumFractionDigits: 1 }).format(x);
function price(x) {
  if (x == null || !Number.isFinite(x)) return "—";
  return x >= 1 ? `$${x.toFixed(4)}` : `$${x.toPrecision(4)}`;
}
function ago(ms) {
  if (!ms) return "—";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `před ${s} s`;
  if (s < 3600) return `před ${Math.round(s / 60)} min`;
  if (s < 86400) return `před ${Math.round(s / 3600)} h`;
  return `před ${Math.round(s / 86400)} d`;
}
const short = (m) => (m ? `${m.slice(0, 4)}…${m.slice(-4)}` : "—");

/** Tiny DOM builder. Strings become text nodes, never HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const $ = (id) => document.getElementById(id);
const fill = (id, ...nodes) => $(id).replaceChildren(...nodes);
const empty = (text) => h("div", { class: "empty" }, text);

// ------------------------------------------------------------------- render

const STATUS_TEXT = { running: "běží", paused: "pauza (jen výstupy)", stopped: "zastaveno" };

function renderStatus() {
  const parts = [`Bot ${STATUS_TEXT[state.status] ?? state.status}`];
  parts.push(busy ? "stahuji data…" : `poslední průchod ${ago(lastRunAt)}`);
  for (const [name, value] of Object.entries(providers)) parts.push(`${name}: ${value}`);
  if (lastError) parts.push(`chyba: ${lastError}`);
  $("statusbar").textContent = parts.join(" · ");
}

function renderControls() {
  const set = (status) => () => {
    state.status = status;
    save();
    render();
    if (status === "running") void tick();
  };
  fill(
    "controls",
    h("button", { type: "button", class: "primary", disabled: state.status === "running", onclick: set("running") }, state.status === "paused" ? "Pokračovat" : "Spustit"),
    h("button", { type: "button", disabled: state.status !== "running", onclick: set("paused"), title: "Žádné nové nákupy, stop-lossy dál fungují" }, "Pauza"),
    h("button", { type: "button", disabled: state.status === "stopped", onclick: set("stopped") }, "Zastavit"),
    h("button", { type: "button", disabled: busy, onclick: () => void tick(true) }, "Obnovit teď"),
  );
}

function stat(label, value, cls = "", hint = "") {
  return h("div", { class: "stat" }, h("span", {}, label), h("strong", { class: cls }, value), hint ? h("span", {}, hint) : null);
}

function renderStats() {
  const b = portfolio(state);
  const closed = state.positions.filter((p) => p.status === "closed");
  const wins = closed.filter((p) => p.realized > 0).length;
  fill(
    "stats",
    stat("Hodnota účtu", money(b.equity), "", `start ${money(state.startingCapital)}`),
    stat("Hotovost", money(b.cash)),
    stat("Realizovaný zisk", signed(b.realized), tone(b.realized)),
    stat("Nerealizovaný", signed(b.unrealized), tone(b.unrealized)),
    stat("Dnes", signed(b.dailyPnl), tone(b.dailyPnl)),
    stat("Úspěšnost", closed.length ? pct(wins / closed.length, 0) : "—", "", `${closed.length} uzavřených`),
    stat("Expozice", pct(b.exposurePct), "", `${b.openPositions} pozic`),
    stat("Poplatky", money(b.fees)),
  );
}

function renderChart() {
  const pts = state.equityHistory;
  if (pts.length < 2) {
    fill("chart", empty("Graf se ukáže po dvou průchodech bota."));
    return;
  }
  const w = 600;
  const hgt = 120;
  const min = Math.min(...pts.map((p) => p.equity));
  const max = Math.max(...pts.map((p) => p.equity));
  const span = max - min || 1;
  const t0 = pts[0].at;
  const tspan = pts[pts.length - 1].at - t0 || 1;
  const coords = pts.map((p) => `${(((p.at - t0) / tspan) * w).toFixed(1)},${(hgt - 6 - ((p.equity - min) / span) * (hgt - 12)).toFixed(1)}`);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hgt}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Hodnota účtu od ${money(min)} do ${money(max)}`);
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", coords.join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "#3fb27f");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(line);
  fill("chart", svg, h("div", { class: "muted" }, `${money(min)} – ${money(max)}`));
}

function closeButton(p) {
  return h(
    "button",
    {
      type: "button",
      onclick: () => {
        const t = lastMarket?.tokens.find((x) => x.mint === p.mint);
        if (!t) {
          alert("Pro tenhle token zatím nejsou čerstvá data. Zkus „Obnovit teď“.");
          return;
        }
        if (!confirm(`Prodat ${p.symbol ?? short(p.mint)} za simulovanou tržní cenu?`)) return;
        const result = closePosition(state, p.id, { priceUsd: t.priceUsd, liquidityUsd: t.liquidityUsd, ageSeconds: (Date.now() - t.observedAt) / 1000 }, Date.now());
        if (!result.ok) alert(`Nejde to: ${result.reason}`);
        save();
        render();
      },
    },
    "Prodat",
  );
}

function positionItem(p) {
  const value = p.quantity * (p.lastPrice ?? p.entryPrice);
  const pnl = p.status === "open" ? value - p.costBasis : p.realized;
  return h(
    "div",
    { class: "item" },
    h("div", { class: "head" }, h("span", { class: "sym" }, p.symbol ?? short(p.mint)), h("span", { class: `mono ${tone(pnl)}` }, signed(pnl))),
    h(
      "div",
      { class: "meta" },
      p.status === "open"
        ? `nákup ${price(p.entryPrice)} · teď ${price(p.lastPrice)} · hodnota ${money(value)} · stop ${price(p.stopPrice)} · cíl ${price(p.partialTaken ? p.takeProfitPrice : p.partialTakeProfitPrice)}`
        : `nákup ${price(p.entryPrice)} · ${p.exitReason} · ${ago(p.closedAt)}`,
    ),
    p.status === "open" ? h("div", { class: "row" }, closeButton(p), h("span", { class: "muted" }, `otevřeno ${ago(p.openedAt)}`)) : null,
  );
}

function renderPositions() {
  const open = state.positions.filter((p) => p.status === "open");
  fill("open-positions", open.length ? h("div", { class: "list" }, open.map(positionItem)) : empty("Žádná otevřená pozice. Bot nakoupí jen když signál projde všemi limity."));
  const closed = state.positions.filter((p) => p.status === "closed").slice(0, 50);
  fill("closed-positions", closed.length ? h("div", { class: "list" }, closed.map(positionItem)) : empty("Zatím nic uzavřeného."));
}

function renderTrades() {
  const rows = state.trades.slice(0, 100);
  fill(
    "trades",
    rows.length
      ? h(
          "div",
          { class: "list" },
          rows.map((t) =>
            h(
              "div",
              { class: "item" },
              h("div", { class: "head" }, h("span", { class: "sym" }, `${t.side === "buy" ? "Nákup" : "Prodej"} ${t.symbol ?? short(t.mint)}`), h("span", { class: `mono ${tone(t.realized ?? 0)}` }, t.realized == null ? money(t.notional) : signed(t.realized))),
              h("div", { class: "meta" }, `${t.reason} · cena ${price(t.price)} · objem ${money(t.notional)} · poplatek ${money(t.fee)} · skluz ${money(t.slippage)} · ${ago(t.at)}`),
            ),
          ),
        )
      : empty("Zatím žádný obchod."),
  );
  fill("log", ...(state.log.length ? state.log.slice(0, 100).map((e) => h("li", {}, `${new Date(e.at).toLocaleString("cs-CZ")} · ${e.text}`)) : [h("li", { class: "muted" }, "Deník je prázdný.")]));
}

function renderRegime() {
  const r = state.lastRegime;
  fill(
    "regime",
    r
      ? h("div", { class: "item" }, h("div", { class: "head" }, h("span", { class: "sym" }, r.regime), h("span", { class: `tag ${r.recommendation === "TRADEABLE" ? "live" : "off"}` }, r.recommendation)), h("div", { class: "meta" }, r.reasons.join("; ")))
      : empty("Trh se vyhodnotí po prvním průchodu."),
  );
}

function renderSignals() {
  const rows = state.lastSignals;
  fill(
    "signals",
    rows.length
      ? h(
          "div",
          { class: "list" },
          rows.map((s) =>
            h(
              "div",
              { class: "item" },
              h("div", { class: "head" }, h("span", { class: "sym" }, s.symbol ?? short(s.mint)), h("span", { class: `tag ${s.action}` }, s.action)),
              h("div", { class: "meta mono" }, `skóre ${s.score ?? "—"} · důvěra ${s.confidence} · bezpečnost ${s.safety}`),
              h("div", { class: "meta" }, s.reasons.join("; ")),
              h("div", { class: "meta" }, s.factors.map((f) => `${f.factor} ${f.used ? Math.round(f.score) : "chybí"}`).join(" · ")),
              s.risk.indicators.length ? h("div", { class: "meta loss" }, s.risk.indicators.join(", ")) : null,
            ),
          ),
        )
      : empty("Signály se spočítají po prvním průchodu."),
  );
}

const FIELDS = [
  ["riskPerTradePct", "Riziko na obchod", "%"],
  ["maxRiskPerTradePct", "Max. riziko na obchod", "%"],
  ["maxPositionPct", "Max. velikost pozice", "%"],
  ["maxPortfolioExposurePct", "Max. expozice účtu", "%"],
  ["maxOpenPositions", "Max. otevřených pozic", ""],
  ["dailyLossLimitPct", "Denní limit ztráty", "%"],
  ["stopLossPct", "Stop-loss", "%"],
  ["partialTakeProfitPct", "Částečný výběr zisku při", "%"],
  ["takeProfitPct", "Konečný výběr zisku při", "%"],
  ["trailingStopPct", "Trailing stop", "%"],
  ["minLiquidityUsd", "Min. likvidita tokenu", "USD"],
  ["maxHoldingHours", "Max. doba držení", "h"],
];

function renderSettings() {
  const form = $("settings-form");
  const inputs = FIELDS.map(([key, label, unit]) => {
    const raw = state.config[key];
    const shown = unit === "%" ? Number((raw * 100).toPrecision(10)) : raw;
    return h("label", {}, `${label}${unit ? ` (${unit})` : ""}`, h("input", { name: key, inputmode: "decimal", value: shown }));
  });
  const notice = h("div", { class: "notice", hidden: true, role: "status" });
  form.replaceChildren(...inputs, notice, h("div", { class: "actions row" }, h("button", { type: "submit", class: "primary" }, "Uložit"), h("button", { type: "button", onclick: () => {
    state.config = { ...DEFAULTS, startingCapital: state.startingCapital };
    save();
    renderSettings();
  } }, "Výchozí hodnoty")));
  form.onsubmit = (event) => {
    event.preventDefault();
    const next = { ...state.config };
    for (const [key, , unit] of FIELDS) {
      const value = Number(String(new FormData(form).get(key)).replace(",", "."));
      next[key] = unit === "%" ? value / 100 : value;
    }
    const problems = validateConfig(next);
    notice.hidden = false;
    if (problems.length) {
      notice.className = "notice error";
      notice.setAttribute("role", "alert");
      notice.textContent = problems.join("; ");
      return;
    }
    state.config = next;
    save();
    notice.className = "notice";
    notice.textContent = "Uloženo. Platí od dalšího průchodu.";
  };
}

function render() {
  renderStatus();
  renderControls();
  renderStats();
  renderChart();
  renderPositions();
  renderRegime();
  renderTrades();
  renderSignals();
}

// --------------------------------------------------------------------- loop

async function tick(force = false) {
  if (busy) return;
  if (!force && lastRunAt && Date.now() - lastRunAt < CYCLE_MS - 1000) return;
  busy = true;
  renderStatus();
  try {
    const keep = state.positions.filter((p) => p.status === "open").map((p) => p.mint);
    const market = await fetchMarket(keep, state.authorities);
    providers = market.providers;
    lastMarket = market;
    runCycle(state, market, Date.now());
    lastError = null;
    save();
  } catch (error) {
    lastError = error instanceof Error ? error.message : "průchod selhal";
  } finally {
    busy = false;
    lastRunAt = Date.now();
    render();
  }
}

// ---------------------------------------------------------------- controls

function setupTabs() {
  for (const button of document.querySelectorAll(".tabs button")) {
    button.addEventListener("click", () => {
      for (const b of document.querySelectorAll(".tabs button")) b.removeAttribute("aria-current");
      button.setAttribute("aria-current", "page");
      for (const section of document.querySelectorAll(".tab")) section.hidden = section.id !== `tab-${button.dataset.tab}`;
    });
  }
}

function setupData() {
  $("export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `atlas-lite-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("import").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.version !== 1 || !Array.isArray(parsed.positions)) throw new Error("to není záloha ATLAS Lite");
      if (!confirm("Nahradit současný účet zálohou?")) return;
      state = { ...parsed, config: { ...DEFAULTS, ...parsed.config } };
      save();
      render();
      renderSettings();
    } catch (error) {
      alert(`Zálohu nejde načíst: ${error.message}`);
    }
  });
  $("reset").addEventListener("click", () => {
    const answer = prompt("Reset smaže všechny obchody a vrátí účet na 500 USD. Napiš RESET pro potvrzení.");
    if (answer !== "RESET") return;
    state = newState({ ...state.config, startingCapital: DEFAULTS.startingCapital });
    save();
    render();
    renderSettings();
    void tick(true);
  });
}

setupTabs();
setupData();
renderSettings();
render();
void tick(true);
setInterval(() => {
  renderStatus();
  void tick();
}, 15_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void tick();
});
