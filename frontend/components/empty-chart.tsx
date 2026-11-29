"use client";

import { useEffect, useRef } from "react";
import { ColorType, createChart } from "lightweight-charts";

export function EmptyChart() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const chart = createChart(element, {
      height: 220,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#71717a",
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      rightPriceScale: { visible: false },
      timeScale: { visible: false },
    });
    const observer = new ResizeObserver(() => {
      chart.applyOptions({ width: element.clientWidth });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, []);

  return (
    <section className="flex flex-col gap-2" aria-label="Market chart">
      <h2 className="font-heading text-lg font-medium">Market chart</h2>
      <p className="text-sm text-muted-foreground">
        No series is loaded. The chart stays empty until a provider supplies market data.
      </p>
      <div ref={ref} className="h-56 w-full" />
    </section>
  );
}
