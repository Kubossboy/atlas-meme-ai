"use client";

import { useEffect, useRef, useState } from "react";
import { AreaSeries, ColorType, CrosshairMode, LineStyle, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";

import type { PortfolioPoint } from "@/lib/types";

// lightweight-charts parses hex and rgb only, not the oklch/lab theme tokens,
// so the chart chrome repeats the dark palette values from globals.css.
const INK_2 = "#949ba6";
const GRID = "#262b33";
const ACCENT = "#3d8bfd"; // single series: blue, so the line never reads as gain or loss

/** Equity over time from stored portfolio snapshots, with crosshair and tooltip. */
export function EquityChart({ points, height = 240 }: { points: PortfolioPoint[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const [hover, setHover] = useState<{ value: number; time: number } | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const chart = createChart(element, {
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: INK_2, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: GRID } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.1 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: INK_2, width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#20252d" },
        horzLine: { color: INK_2, width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#20252d" },
      },
      handleScroll: false,
      handleScale: false,
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: ACCENT,
      topColor: "rgba(61,139,253,0.22)",
      bottomColor: "rgba(61,139,253,0)",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: "#14171d",
      crosshairMarkerBorderWidth: 2,
      priceFormat: { type: "custom", formatter: (v: number) => `$${v.toFixed(2)}`, minMove: 0.01 },
    });
    chart.subscribeCrosshairMove((param) => {
      const point = param.seriesData.get(series) as { value?: number } | undefined;
      if (param.time && point?.value !== undefined) {
        setHover({ value: point.value, time: Number(param.time) });
      } else {
        setHover(null);
      }
    });
    chartRef.current = chart;
    seriesRef.current = series;
    const observer = new ResizeObserver(() => chart.applyOptions({ width: element.clientWidth }));
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [height]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) {
      return;
    }
    const byTime = new Map<number, number>();
    for (const point of points) {
      if (!point.captured_at || point.equity === null) {
        continue;
      }
      const seconds = Math.floor(new Date(point.captured_at).getTime() / 1000);
      const value = Number(point.equity);
      if (Number.isFinite(seconds) && Number.isFinite(value)) {
        byTime.set(seconds, value);
      }
    }
    const data = [...byTime.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
    series.setData(data);
    chartRef.current?.timeScale().fitContent();
  }, [points]);

  return (
    <div className="relative">
      <div className="pointer-events-none absolute top-1 left-1 z-10 h-5 text-xs text-muted-foreground" aria-live="polite">
        {hover ? (
          <span>
            <span className="font-medium text-foreground">${hover.value.toFixed(2)}</span>{" "}
            {new Date(hover.time * 1000).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
          </span>
        ) : null}
      </div>
      <div ref={ref} className="w-full" style={{ height }} role="img" aria-label="Account equity over time" />
    </div>
  );
}
