"use client";

import { useEffect, useRef } from "react";
import { AreaSeries, ColorType, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";

import type { PortfolioPoint } from "@/lib/types";

/** Equity over time from stored portfolio snapshots. Draws nothing it was not given. */
export function EquityChart({ points, height = 220 }: { points: PortfolioPoint[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Area"> | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    // lightweight-charts parses hex and rgb only, not the oklch/lab theme tokens.
    const muted = "#9399a3";
    const gain = "#3fb27f";
    const chart = createChart(element, {
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: muted, fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: "rgba(255,255,255,0.05)" } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true },
      crosshair: { horzLine: { labelVisible: true }, vertLine: { labelVisible: true } },
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: gain,
      topColor: "rgba(63,178,127,0.18)",
      bottomColor: "rgba(63,178,127,0)",
      lineWidth: 2,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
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

  return <div ref={ref} className="w-full" style={{ height }} role="img" aria-label="Equity history chart" />;
}
