"use client";

import { ExternalLink, X as Close } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type ISeriesApi,
  type SeriesType,
  type UTCTimestamp,
} from "lightweight-charts";

import { EmptyState, Loaded, Pnl, Status } from "@/components/atlas/ui";
import {
  EMPTY,
  ago,
  compactUsd,
  num,
  pct,
  price,
  signedUsd,
  time,
  usd,
} from "@/lib/format";
import { useApi, type Resource } from "@/lib/use-api";
import { fetchCandles as fetchCandlesJs } from "@/lib/local/candles.js";
import { factsFromDex } from "@/lib/local/tokeninfo.js";

type Fill = {
  id: number;
  side: string;
  reason: string;
  price: string;
  quantity: string;
  notional_usd: string;
  fee_usd: string;
  executed_at: string;
};
type Detail = {
  id: number;
  mint: string;
  symbol: string | null;
  status: string;
  entry_price: string;
  last_price: string | null;
  last_marked_at: string | null;
  market_value_usd: string | null;
  cost_basis_usd: string | null;
  entry_cost_usd: string | null;
  unrealized_pnl_usd: string | null;
  realized_pnl_usd: string | null;
  fees_usd: string | null;
  slippage_usd: string | null;
  stop_price: string | null;
  partial_take_profit_price: string | null;
  take_profit_price: string | null;
  trailing_stop_pct: string | null;
  high_water_price: string | null;
  partial_taken: boolean;
  exit_reason: string | null;
  opened_at: string;
  closed_at: string | null;
  /** Server fallback for candles; set for tokens without a position. */
  candles_url?: string;
  score: number | null;
  entry_confidence: number | null;
  entry_safety: number | null;
  entry_model_p: number | null;
  entry_factors: Record<string, number>;
  entry_reasons: string[];
  path: { time: number; price: number }[];
  fills: Fill[];
  token: {
    pair_url: string | null;
    liquidity_usd: string | null;
    volume_h24: string | null;
    price_change_h24: string | null;
    price_change_h1: string | null;
    market_cap: string | null;
  } | null;
  signal_now: {
    action: string;
    score: number | null;
    reasons: string[];
  } | null;
};

const FACTOR_LABELS: Record<string, string> = {
  onchain_momentum: "Momentum",
  token_safety: "Safety",
  market: "Market",
  trading_activity: "Activity",
  smart_money: "Smart money",
};

// lightweight-charts takes hex/rgb only; these repeat the dark theme values.
const INK_2 = "#949ba6";
const GRID = "#262b33";
const LINE = "#3d8bfd";
const GAIN = "#3fb950";
const LOSS = "#f85149";
const NEUTRAL = "#8b949e";

function PositionChart({ detail }: { detail: Detail }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || detail.path.length < 1) return;
    const chart = createChart(element, {
      height: 220,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: INK_2,
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: GRID } },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.12, bottom: 0.08 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: { mode: CrosshairMode.Magnet },
      handleScroll: false,
      handleScale: false,
    });
    const series = chart.addSeries(LineSeries, {
      color: LINE,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      priceFormat: {
        type: "custom",
        formatter: (v: number) => price(v),
        minMove: 1e-12,
      },
    });
    // one point per second at most; the chart needs strictly increasing times
    const seen = new Set<number>();
    const points = detail.path
      .filter((p) => !seen.has(p.time) && seen.add(p.time))
      .sort((a, b) => a.time - b.time)
      .map((p) => ({ time: p.time as UTCTimestamp, value: p.price }));
    series.setData(points);
    // keep the entry and the nearest exit levels in view, not only the price line
    const levels = [
      detail.entry_price,
      detail.status === "open" ? detail.stop_price : null,
      detail.status === "open" && !detail.partial_taken
        ? detail.partial_take_profit_price
        : null,
    ]
      .map(Number)
      .filter((v) => Number.isFinite(v) && v > 0);
    series.applyOptions({
      autoscaleInfoProvider: (
        original: () => {
          priceRange: { minValue: number; maxValue: number };
        } | null,
      ) => {
        const res = original();
        if (!res || !levels.length) return res;
        return {
          ...res,
          priceRange: {
            minValue: Math.min(res.priceRange.minValue, ...levels),
            maxValue: Math.max(res.priceRange.maxValue, ...levels),
          },
        };
      },
    });
    const line = (
      value: string | null,
      title: string,
      color: string,
      style = LineStyle.Dashed,
    ) => {
      const v = Number(value);
      if (value != null && Number.isFinite(v) && v > 0)
        series.createPriceLine({
          price: v,
          color,
          lineWidth: 1,
          lineStyle: style,
          axisLabelVisible: true,
          title,
        });
    };
    line(detail.entry_price, "entry", NEUTRAL, LineStyle.Solid);
    if (detail.status === "open") {
      line(detail.stop_price, "stop", LOSS);
      if (!detail.partial_taken)
        line(detail.partial_take_profit_price, "partial TP", GAIN);
      line(detail.take_profit_price, "TP", GAIN);
      if (
        detail.partial_taken &&
        detail.high_water_price &&
        detail.trailing_stop_pct
      ) {
        line(
          String(
            Number(detail.high_water_price) *
              (1 - Number(detail.trailing_stop_pct)),
          ),
          "trail",
          LOSS,
        );
      }
    }
    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() =>
      chart.applyOptions({ width: element.clientWidth }),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [detail]);
  if (detail.path.length < 2) {
    return (
      <EmptyState title="Chart starts after the first minute">
        The bot records the price once a minute while the position is open.
      </EmptyState>
    );
  }
  return (
    <div
      ref={ref}
      className="w-full"
      aria-label={`Price of ${detail.symbol ?? "the token"} since entry`}
      role="img"
    />
  );
}

/** OHLC from the bot's own price marks (about one a minute), when no market candles are reachable. */
function candlesFromPath(
  path: { time: number; price: number }[],
  step: number,
): Candle[] {
  const out: Candle[] = [];
  for (const { time, price: v } of [...path].sort((a, b) => a.time - b.time)) {
    const t = Math.floor(time / step) * step;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, v);
      last.low = Math.min(last.low, v);
      last.close = v;
    } else
      out.push({
        time: t,
        open: last ? last.close : v,
        high: Math.max(v, last ? last.close : v),
        low: Math.min(v, last ? last.close : v),
        close: v,
        volume: 0,
      });
  }
  return out;
}

/** Browser-side caches: candles and DexScreener answers come from the viewer's own connection. */
const BROWSER_CANDLES: Record<string, unknown> = {};
type CandleData = { candles: Candle[]; pool: string; source: string };
const fetchCandles = fetchCandlesJs as unknown as (
  mint: string,
  options: Record<string, unknown>,
) => Promise<{ candles: Candle[]; pool: string }>;

/**
 * Candles are fetched by the browser first (GeckoTerminal allows it, costs no
 * Cloudflare request, and the viewer's IP is not rate limited like Cloudflare's
 * shared one); the Worker route is the fallback.
 */
function useCandles(detail: Detail, tf: string): Resource<CandleData> {
  const [state, setState] = useState<{
    key: string;
    data: CandleData | null;
    failed: boolean;
  }>({ key: "", data: null, failed: false });
  const key = `${detail.candles_url ?? detail.id}:${tf}`;
  const browserFailed = state.key === key && state.failed && !state.data;
  // The Worker is asked only when the browser could not reach GeckoTerminal.
  const server = useApi<CandleData>(
    browserFailed
      ? `${detail.candles_url ?? `/api/v1/positions/${detail.id}/candles`}?tf=${tf}`
      : null,
    60000,
  );
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchCandles(detail.mint, {
        pairUrl: detail.token?.pair_url ?? null,
        timeframe: tf,
        from: detail.opened_at ? Date.parse(detail.opened_at) : null,
        to: detail.closed_at ? Date.parse(detail.closed_at) : null,
        cache: BROWSER_CANDLES,
      })
        .then(
          (r) =>
            !cancelled &&
            setState({
              key,
              data: { ...r, source: "GeckoTerminal" },
              failed: false,
            }),
        )
        .catch(
          () =>
            !cancelled &&
            setState((old) => ({
              key,
              data: old.key === key ? old.data : null,
              failed: true,
            })),
        );
    void load();
    const timer = window.setInterval(
      () => document.hidden || void load(),
      30000,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    key,
    detail.mint,
    detail.token?.pair_url,
    detail.opened_at,
    detail.closed_at,
    tf,
  ]);
  const mine = state.key === key ? state : { data: null, failed: false };
  if (mine.data)
    return {
      data: mine.data,
      error: null,
      loading: false,
      reload: server.reload,
    };
  if (!mine.failed)
    return { data: null, error: null, loading: true, reload: server.reload };
  return server;
}

type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
const TIMEFRAMES = ["1m", "5m", "15m", "1h"] as const;
const TF_SECONDS: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
};

/** Entry, stop and take-profit lines; the stop and partial target stay in view. */
function addLevels(series: ISeriesApi<SeriesType>, detail: Detail) {
  const line = (
    value: string | null,
    title: string,
    color: string,
    style = LineStyle.Dashed,
  ) => {
    const v = Number(value);
    if (value != null && Number.isFinite(v) && v > 0)
      series.createPriceLine({
        price: v,
        color,
        lineWidth: 1,
        lineStyle: style,
        axisLabelVisible: true,
        title,
      });
  };
  line(detail.entry_price, "entry", NEUTRAL, LineStyle.Solid);
  if (detail.status === "open") {
    line(detail.stop_price, "stop", LOSS);
    if (!detail.partial_taken)
      line(detail.partial_take_profit_price, "partial TP", GAIN);
    line(detail.take_profit_price, "TP", GAIN);
    if (
      detail.partial_taken &&
      detail.high_water_price &&
      detail.trailing_stop_pct
    ) {
      line(
        String(
          Number(detail.high_water_price) *
            (1 - Number(detail.trailing_stop_pct)),
        ),
        "trail",
        LOSS,
      );
    }
  }
  const levels = [
    detail.entry_price,
    detail.status === "open" ? detail.stop_price : null,
    detail.status === "open" && !detail.partial_taken
      ? detail.partial_take_profit_price
      : null,
  ]
    .map(Number)
    .filter((v) => Number.isFinite(v) && v > 0);
  series.applyOptions({
    autoscaleInfoProvider: (
      original: () => {
        priceRange: { minValue: number; maxValue: number };
      } | null,
    ) => {
      const res = original();
      if (!res || !levels.length) return res;
      return {
        ...res,
        priceRange: {
          minValue: Math.min(res.priceRange.minValue, ...levels),
          maxValue: Math.max(res.priceRange.maxValue, ...levels),
        },
      };
    },
  });
}

/** Real OHLCV candles of the token's pool (GeckoTerminal) with volume, levels and the bot's fills. */
function CandleChart({ detail }: { detail: Detail }) {
  const [tf, setTf] = useState<string>("1m");
  const candles = useCandles(detail, tf);
  const ref = useRef<HTMLDivElement>(null);
  const fromPath = Boolean(!candles.data && candles.error);
  const rows = useMemo(
    () =>
      candles.data?.candles ??
      (fromPath ? candlesFromPath(detail.path, TF_SECONDS[tf] ?? 60) : []),
    [candles.data, fromPath, detail.path, tf],
  );
  useEffect(() => {
    const element = ref.current;
    if (!element || rows.length < 2) return;
    const chart = createChart(element, {
      height: 260,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: INK_2,
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: GRID } },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.1, bottom: 0.22 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 3,
      },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: GAIN,
      downColor: LOSS,
      borderVisible: false,
      wickUpColor: GAIN,
      wickDownColor: LOSS,
      priceLineVisible: false,
      priceFormat: {
        type: "custom",
        formatter: (v: number) => price(v),
        minMove: 1e-12,
      },
    });
    series.setData(
      rows.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    if (!fromPath) {
      const volume = chart.addSeries(HistogramSeries, {
        priceScaleId: "vol",
        priceFormat: { type: "volume" },
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart
        .priceScale("vol")
        .applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      volume.setData(
        rows.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.volume,
          color:
            c.close >= c.open ? "rgba(63,185,80,0.35)" : "rgba(248,81,73,0.35)",
        })),
      );
    }
    addLevels(series, detail);
    // the bot's buys and sells, on the candle they fall in
    const step = TF_SECONDS[tf] ?? 60;
    const times = new Set(rows.map((c) => c.time));
    const markers = detail.fills
      .map((fill) => ({
        fill,
        t: Math.floor(Date.parse(fill.executed_at) / 1000 / step) * step,
      }))
      .filter(({ t }) => times.has(t))
      .sort((a, b) => a.t - b.t)
      .map(({ fill, t }) => ({
        time: t as UTCTimestamp,
        position:
          fill.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
        color: fill.side === "buy" ? LINE : "#f0b429",
        shape:
          fill.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
        text: fill.side === "buy" ? "buy" : fill.reason.replaceAll("_", " "),
      }));
    createSeriesMarkers(series, markers);
    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() =>
      chart.applyOptions({ width: element.clientWidth }),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [rows, detail, tf, fromPath]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1" role="group" aria-label="Candle size">
          {TIMEFRAMES.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tf === value}
              onClick={() => setTf(value)}
              className={`rounded-md px-2.5 py-1 text-xs ${tf === value ? "bg-surface-2 font-medium text-foreground" : "text-muted-foreground"}`}
            >
              {value}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {fromPath && rows.length >= 2
            ? "candles: the bot's own price marks"
            : "candles: GeckoTerminal"}
        </span>
      </div>
      {fromPath && rows.length >= 2 ? (
        <span className="text-xs text-muted-foreground">
          GeckoTerminal is unreachable right now ({candles.error}); no volume
          shown.
        </span>
      ) : null}
      {rows.length >= 2 ? (
        <div
          ref={ref}
          className="w-full"
          role="img"
          aria-label={`${tf} candles of ${detail.symbol ?? "the token"}`}
        />
      ) : candles.error && detail.path.length >= 2 ? (
        <PositionChart detail={detail} />
      ) : candles.error ? (
        <div className="flex h-[120px] items-center justify-center text-center text-xs text-muted-foreground">
          {candles.error}
        </div>
      ) : (
        <div className="flex h-[260px] items-center justify-center text-xs text-muted-foreground">
          {candles.loading ? "Loading candles" : "No candles for this period"}
        </div>
      )}
    </div>
  );
}

type Window = {
  price_change_pct: number | null;
  buy_volume_usd: number | null;
  sell_volume_usd: number | null;
  buys: number | null;
  sells: number | null;
  traders: number | null;
  net_buyers: number | null;
  holder_change_pct: number | null;
};
type DexWindow = {
  buys: number | null;
  sells: number | null;
  volume_usd: number | null;
  price_change_pct: number | null;
};
type TokenInfo = {
  jupiter: {
    name: string | null;
    holders: number | null;
    organic_score: number | null;
    organic_label: string | null;
    top_holders_pct: number | null;
    dev_balance_pct: number | null;
    mint_authority_disabled: boolean | null;
    freeze_authority_disabled: boolean | null;
    market_cap: number | null;
    fdv: number | null;
    liquidity_usd: number | null;
    circulating_supply: number | null;
    total_supply: number | null;
    launchpad: string | null;
    created_at: string | null;
    website: string | null;
    twitter: string | null;
    telegram: string | null;
    windows: Record<string, Window | null>;
  } | null;
  pool: {
    dex: string | null;
    pair_url: string | null;
    quote_symbol: string | null;
    pair_created_at: number | null;
    liquidity_usd: number | null;
    market_cap: number | null;
    fdv: number | null;
    windows: Record<string, DexWindow>;
    websites: { label: string; url: string }[];
    socials: { type: string; url: string }[];
  } | null;
  top_holders:
    | {
        owner: string | null;
        token_account: string;
        amount: number | null;
        pct: number | null;
        is_pool: boolean;
      }[]
    | null;
  sources: Record<string, string>;
};

const shortAddr = (a: string | null) =>
  a ? `${a.slice(0, 4)}…${a.slice(-4)}` : EMPTY;
const signedPct = (v: number | null | undefined) =>
  v == null ? EMPTY : `${v >= 0 ? "+" : ""}${num(v, 1)}%`;
const sameUrl = (a: string, b: string) =>
  a
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace("://www.", "://")
    .replace("twitter.com", "x.com") ===
  b
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace("://www.", "://")
    .replace("twitter.com", "x.com");
const safeLink = (u: string | null | undefined) =>
  u && /^https:\/\//.test(u) ? u : null;

/** Holders, activity by window, supply and links, like a DexScreener token page. */
function TokenFacts({ mint }: { mint: string }) {
  const info = useApi<TokenInfo>(`/api/v1/token-info/${mint}`, 60000);
  const [browserPool, setBrowserPool] = useState<TokenInfo["pool"]>(null);
  const serverPoolFailed = Boolean(info.data && !info.data.pool);
  useEffect(() => {
    if (!serverPoolFailed) return;
    let cancelled = false;
    // DexScreener limits Cloudflare's shared IPs; the viewer's browser asks it directly.
    fetch(`https://api.dexscreener.com/tokens/v1/solana/${mint}`)
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)),
      )
      .then(
        (pairs) =>
          !cancelled &&
          setBrowserPool(factsFromDex(pairs) as TokenInfo["pool"]),
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mint, serverPoolFailed]);
  return (
    <Loaded resource={info}>
      {(t) => {
        const j = t.jupiter;
        const pool = t.pool ?? browserPool;
        const dexStatus = t.pool
          ? t.sources.dexscreener
          : browserPool
            ? "live (browser)"
            : t.sources.dexscreener;
        const windows = ["5m", "1h", "6h", "24h"];
        const created = pool?.pair_created_at
          ? new Date(pool.pair_created_at).toISOString()
          : j?.created_at;
        const links = [
          ...(pool?.websites ?? []).map((w) => ({
            label: w.label,
            url: w.url,
          })),
          ...(pool?.socials ?? []).map((x) => ({ label: x.type, url: x.url })),
          ...[
            j?.website && { label: "website", url: j.website },
            j?.twitter && { label: "X", url: j.twitter },
            j?.telegram && { label: "telegram", url: j.telegram },
          ].filter(Boolean),
        ]
          .map((l) => l as { label: string; url: string })
          .filter(
            (l, i, all) =>
              safeLink(l.url) &&
              all.findIndex((x) => sameUrl(x.url, l.url)) === i,
          );
        return (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Fact label="Holders">{num(j?.holders ?? null, 0)}</Fact>
              <Fact label="Top 10 holders">
                {j?.top_holders_pct == null
                  ? EMPTY
                  : `${num(j.top_holders_pct, 1)}%`}
              </Fact>
              <Fact label="Market cap">
                {compactUsd(j?.market_cap ?? pool?.market_cap ?? null)}
              </Fact>
              <Fact label="FDV">{compactUsd(j?.fdv ?? pool?.fdv ?? null)}</Fact>
              <Fact label="Liquidity">
                {compactUsd(pool?.liquidity_usd ?? j?.liquidity_usd ?? null)}
              </Fact>
              <Fact label="Pool age">
                {created ? ago(created).replace(" ago", "") : EMPTY}
              </Fact>
              <Fact label="DEX">
                {pool?.dex
                  ? `${pool.dex}${pool.quote_symbol ? ` · ${pool.quote_symbol}` : ""}`
                  : EMPTY}
              </Fact>
              <Fact label="Mint authority">
                {j?.mint_authority_disabled == null
                  ? EMPTY
                  : j.mint_authority_disabled
                    ? "revoked"
                    : "ACTIVE"}
              </Fact>
              <Fact label="Freeze authority">
                {j?.freeze_authority_disabled == null
                  ? EMPTY
                  : j.freeze_authority_disabled
                    ? "revoked"
                    : "ACTIVE"}
              </Fact>
              <Fact label="Organic score">
                {j?.organic_score == null
                  ? EMPTY
                  : `${num(j.organic_score, 0)}${j.organic_label ? ` (${j.organic_label})` : ""}`}
              </Fact>
              {j?.dev_balance_pct != null ? (
                <Fact label="Dev holds">{`${num(j.dev_balance_pct, 2)}%`}</Fact>
              ) : null}
              {j?.launchpad ? (
                <Fact label="Launchpad">{j.launchpad}</Fact>
              ) : null}
            </div>

            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="bg-surface-2 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-medium" />
                    {windows.map((w) => (
                      <th
                        key={w}
                        className="px-2 py-1.5 text-right font-medium"
                      >
                        {w}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
                  {[
                    [
                      "Price",
                      (w: string) =>
                        signedPct(
                          j?.windows[w]?.price_change_pct ??
                            pool?.windows[w]?.price_change_pct,
                        ),
                    ],
                    [
                      "Volume",
                      (w: string) =>
                        compactUsd(
                          pool?.windows[w]?.volume_usd ??
                            ((j?.windows[w]?.buy_volume_usd ?? 0) +
                              (j?.windows[w]?.sell_volume_usd ?? 0) ||
                              null),
                        ),
                    ],
                    [
                      "Buys",
                      (w: string) =>
                        num(
                          pool?.windows[w]?.buys ?? j?.windows[w]?.buys ?? null,
                          0,
                        ),
                    ],
                    [
                      "Sells",
                      (w: string) =>
                        num(
                          pool?.windows[w]?.sells ??
                            j?.windows[w]?.sells ??
                            null,
                          0,
                        ),
                    ],
                    [
                      "Traders",
                      (w: string) => num(j?.windows[w]?.traders ?? null, 0),
                    ],
                    [
                      "Holders",
                      (w: string) =>
                        signedPct(j?.windows[w]?.holder_change_pct),
                    ],
                  ].map(([label, cell]) => (
                    <tr
                      key={label as string}
                      className="border-t border-border"
                    >
                      <td className="px-2 py-1.5 font-sans text-muted-foreground">
                        {label as string}
                      </td>
                      {windows.map((w) => (
                        <td key={w} className="px-2 py-1.5 text-right">
                          {(cell as (w: string) => string)(w)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Top holders</span>
              {t.top_holders?.length ? (
                <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {t.top_holders.map((h, i) => (
                    <li
                      key={h.token_account}
                      className="flex items-center gap-2 px-3 py-1.5 text-xs"
                    >
                      <span className="w-5 text-muted-foreground">{i + 1}</span>
                      <a
                        href={`https://solscan.io/account/${h.owner ?? h.token_account}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono underline"
                      >
                        {shortAddr(h.owner ?? h.token_account)}
                      </a>
                      {h.is_pool ? (
                        <span className="text-muted-foreground">pool</span>
                      ) : null}
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <span
                          className="block h-full rounded-full"
                          style={{
                            width: `${Math.min(100, (h.pct ?? 0) * 100 * 3)}%`,
                            background: LINE,
                          }}
                        />
                      </span>
                      <span className="w-14 text-right font-mono tabular-nums">
                        {h.pct == null ? EMPTY : pct(h.pct, 2)}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t.sources.helius}
                </span>
              )}
              <span className="text-[11px] text-muted-foreground">
                Largest token accounts; the list can include pool and exchange
                accounts.
              </span>
            </div>

            {links.length ? (
              <div className="flex flex-wrap gap-3 text-xs">
                {links.map((l) => (
                  <a
                    key={l.url}
                    href={l.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline"
                  >
                    {l.label} <ExternalLink className="size-3" aria-hidden />
                  </a>
                ))}
              </div>
            ) : null}
            <span className="text-[11px] text-muted-foreground">
              Sources: Jupiter{" "}
              {t.sources.jupiter.startsWith("live") ? "✓" : "✗"} · DexScreener{" "}
              {dexStatus.startsWith("live") ? "✓" : "✗"} · Helius{" "}
              {t.sources.helius.startsWith("live") ? "✓" : "✗"}
            </span>
          </div>
        );
      }}
    </Loaded>
  );
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="font-mono text-sm tabular-nums">{children}</span>
    </div>
  );
}

function duration(from: string, to: string | null): string {
  const ms = (to ? Date.parse(to) : Date.now()) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return EMPTY;
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? `${hours} h ${minutes % 60} min`
    : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function Body({ detail }: { detail: Detail }) {
  const open = detail.status === "open";
  const pnl = open ? detail.unrealized_pnl_usd : detail.realized_pnl_usd;
  const cost = Number(detail.entry_cost_usd ?? detail.cost_basis_usd);
  const pnlPct = cost > 0 && pnl != null ? Number(pnl) / cost : null;
  const move =
    detail.last_price && Number(detail.entry_price) > 0
      ? Number(detail.last_price) / Number(detail.entry_price) - 1
      : null;
  const dex =
    detail.token?.pair_url ?? `https://dexscreener.com/solana/${detail.mint}`;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-[11px] text-muted-foreground">
            {open ? "Unrealized" : "Realized"}
          </span>
          <Pnl value={pnl}>
            <span className="text-2xl font-semibold">{signedUsd(pnl)}</span>
          </Pnl>
          <span className="text-xs text-muted-foreground">
            {pnlPct == null
              ? EMPTY
              : `${pnlPct >= 0 ? "+" : ""}${pct(pnlPct, 1)} of the entry cost`}{" "}
            · price{" "}
            {move == null ? EMPTY : `${move >= 0 ? "+" : ""}${pct(move, 1)}`}{" "}
            since entry
          </span>
        </div>
        <Status value={open ? "open" : (detail.exit_reason ?? "closed")} />
      </div>

      <CandleChart detail={detail} />

      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Fact label="Entry price">{price(detail.entry_price)}</Fact>
        <Fact label={open ? "Current price" : "Last price"}>
          {price(detail.last_price)}
        </Fact>
        <Fact label={open ? "Value now" : "Entry cost"}>
          {usd(open ? detail.market_value_usd : detail.entry_cost_usd)}
        </Fact>
        <Fact label="Stop loss">{price(detail.stop_price)}</Fact>
        <Fact label="Partial take profit">
          {detail.partial_taken
            ? "taken"
            : price(detail.partial_take_profit_price)}
        </Fact>
        <Fact label="Take profit">{price(detail.take_profit_price)}</Fact>
        <Fact label="Highest price">{price(detail.high_water_price)}</Fact>
        <Fact label="Fees + slippage">
          {usd(
            Number(detail.fees_usd ?? 0) + Number(detail.slippage_usd ?? 0),
            3,
          )}
        </Fact>
        <Fact label={open ? "Held for" : "Held"}>
          {duration(detail.opened_at, detail.closed_at)}
        </Fact>
        <Fact label="Opened">{time(detail.opened_at)}</Fact>
        {detail.closed_at ? (
          <Fact label="Closed">{time(detail.closed_at)}</Fact>
        ) : null}
        {detail.token ? (
          <Fact label="Liquidity now">
            {compactUsd(detail.token.liquidity_usd)}
          </Fact>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Token</span>
        <TokenFacts mint={detail.mint} />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Why the bot bought</span>
        <span className="text-xs text-muted-foreground">
          Score {num(detail.score, 1)} · confidence{" "}
          {pct(detail.entry_confidence, 0)} · safety{" "}
          {num(detail.entry_safety, 0)}
          {detail.entry_model_p != null
            ? ` · model ${pct(detail.entry_model_p, 0)} win chance`
            : ""}
        </span>
        {Object.keys(detail.entry_factors).length ? (
          <ul className="flex flex-col gap-1.5">
            {Object.entries(detail.entry_factors).map(([factor, score]) => (
              <li key={factor} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 text-muted-foreground">
                  {FACTOR_LABELS[factor] ?? factor}
                </span>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                  <span
                    className="block h-full rounded-full"
                    style={{
                      width: `${Math.max(0, Math.min(100, score))}%`,
                      background:
                        score >= 60 ? GAIN : score >= 40 ? LINE : LOSS,
                    }}
                  />
                </span>
                <span className="w-8 text-right font-mono tabular-nums">
                  {Math.round(score)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-xs text-muted-foreground">
            Factor scores were not stored for this older position.
          </span>
        )}
        {detail.entry_reasons.length ? (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {detail.entry_reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {open && detail.signal_now ? (
          <span className="text-xs text-muted-foreground">
            Signal now: {detail.signal_now.action} (score{" "}
            {num(detail.signal_now.score, 1)})
          </span>
        ) : null}
      </div>

      {detail.fills.length ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Fills</span>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {detail.fills.map((fill) => (
              <li
                key={fill.id}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <span className="flex flex-col">
                  <span
                    className={fill.side === "buy" ? "text-gain" : "text-loss"}
                  >
                    {fill.side} · {fill.reason.replaceAll("_", " ")}
                  </span>
                  <span className="text-muted-foreground">
                    {ago(fill.executed_at)}
                  </span>
                </span>
                <span className="flex flex-col items-end font-mono tabular-nums">
                  <span>{usd(fill.notional_usd)}</span>
                  <span className="text-muted-foreground">
                    @ {price(fill.price)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3 text-xs">
        <a
          href={dex}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          DexScreener chart <ExternalLink className="size-3" aria-hidden />
        </a>
        <a
          href={`https://solscan.io/token/${detail.mint}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          Solscan <ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
    </div>
  );
}

/** Bottom sheet on phones, centered panel on wider screens. */
/** Bottom sheet on phones, centered panel on wider screens; Escape closes it. */
function Sheet({
  title,
  subtitle,
  label,
  onClose,
  children,
}: {
  title: string;
  subtitle: string;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-background sm:max-w-2xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-semibold">{title}</span>
            <span className="truncate text-[11px] text-muted-foreground">{subtitle}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-muted-foreground"
            aria-label="Close details"
          >
            <Close className="size-5" aria-hidden />
          </button>
        </div>
        <div className="overflow-y-auto px-4 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
          {children}
        </div>
      </div>
    </div>
  );
}

export function PositionDetail({
  id,
  symbol,
  onClose,
}: {
  id: number;
  symbol: string | null;
  onClose: () => void;
}) {
  const detail = useApi<Detail>(`/api/v1/positions/${id}`, 15000, [
    "paper_trades",
  ]);
  return (
    <Sheet
      title={symbol ?? "Position"}
      subtitle={`paper position #${id}`}
      label={`Position ${symbol ?? id}`}
      onClose={onClose}
    >
      <Loaded resource={detail}>{(body) => <Body detail={body} />}</Loaded>
    </Sheet>
  );
}

type TokenSignal = {
  mint: string;
  symbol: string | null;
  name: string | null;
  price_usd: string | number | null;
  safety: {
    action: string;
    score: number | null;
    risk_score: number | null;
    evidence: { confirmed_facts?: string[]; risk_indicators?: string[]; unknown?: string[] } | null;
  } | null;
  pair_url?: string | null;
};

/** A scanned token: candles, market data, holders and the bot's latest decision. */
export function TokenSheet({ mint, onClose }: { mint: string; onClose: () => void }) {
  const token = useApi<TokenSignal>(`/api/v1/tokens/${mint}`, 30000, ["signals"]);
  const t = token.data;
  // Candle chart without a position: no levels, fills or price record.
  const subject = useMemo(
    () =>
      ({
        id: -1,
        mint,
        symbol: t?.symbol ?? null,
        status: "watch",
        entry_price: null,
        stop_price: null,
        partial_take_profit_price: null,
        take_profit_price: null,
        trailing_stop_pct: null,
        high_water_price: null,
        partial_taken: false,
        opened_at: null,
        closed_at: null,
        path: [],
        fills: [],
        token: { pair_url: t?.pair_url ?? null },
        candles_url: `/api/v1/tokens/${mint}/candles`,
      }) as unknown as Detail,
    [mint, t?.symbol, t?.pair_url],
  );
  return (
    <Sheet
      title={t?.symbol ?? "Token"}
      subtitle={t?.name ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`}
      label={`Token ${t?.symbol ?? mint}`}
      onClose={onClose}
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="font-mono text-2xl tabular-nums">{t ? price(t.price_usd) : EMPTY}</span>
          {t?.safety ? (
            <span className="flex items-center gap-2 text-sm">
              <span className="rounded-full border border-border px-2.5 py-0.5 font-medium">{t.safety.action}</span>
              <span className="font-mono text-xs text-muted-foreground">
                score {num(t.safety.score, 0)} · risk {num(t.safety.risk_score, 0)}
              </span>
            </span>
          ) : null}
        </div>
        <CandleChart detail={subject} />
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Token</span>
          <TokenFacts mint={mint} />
        </div>
        {t?.safety?.evidence ? (
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Bot&apos;s checks</span>
            <ul className="flex flex-col gap-1 text-xs">
              {t.safety.evidence.confirmed_facts?.map((fact) => <li key={fact}>Confirmed: {fact}</li>)}
              {t.safety.evidence.risk_indicators?.map((risk) => (
                <li key={risk} className="text-loss">
                  Risk: {risk}
                </li>
              ))}
              {t.safety.evidence.unknown?.length ? (
                <li className="text-muted-foreground">Unknown: {t.safety.evidence.unknown.join(", ")}</li>
              ) : null}
            </ul>
          </div>
        ) : null}
        <p className="break-all font-mono text-[11px] text-muted-foreground">{mint}</p>
        <div className="flex flex-wrap gap-4 text-sm">
          <a href={t?.pair_url ?? `https://dexscreener.com/solana/${mint}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
            DexScreener <ExternalLink className="size-3.5" aria-hidden />
          </a>
          <a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
            Solscan <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </div>
      </div>
    </Sheet>
  );
}
