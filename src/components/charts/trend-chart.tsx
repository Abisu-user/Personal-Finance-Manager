"use client";

import { useMemo, useRef, useState } from "react";
import { formatMoney } from "@/lib/money/decimal";
import type { Range } from "@/lib/finance/history";

export interface TrendPoint {
  date: string;
  value: number;
  /** 參考線（例如投入成本），可省略 */
  ref?: number;
}

export const RANGES: Array<[Range, string]> = [
  ["1M", "1 個月"],
  ["3M", "3 個月"],
  ["1Y", "1 年"],
  ["ALL", "全部"],
];

export function RangeTabs({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface-2 p-1" role="group" aria-label="期間">
      {RANGES.map(([r, label]) => (
        <button
          key={r}
          onClick={() => onChange(r)}
          aria-pressed={value === r}
          className={`h-7 rounded-lg text-xs ${value === r ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const W = 320;
const H = 140;
const PAD_Y = 8;

/**
 * 輕量走勢圖（SVG）。顏色用 CSS class，跟隨深淺色與紅漲綠跌設定。
 * 手指或滑鼠移動時顯示該日數值。
 */
export function TrendChart({
  points,
  label,
  refLabel,
  tone = "accent",
}: {
  points: TrendPoint[];
  label: string;
  refLabel?: string;
  tone?: "accent" | "pnl";
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const geo = useMemo(() => {
    if (points.length === 0) return null;
    const vals = points.flatMap((p) => (p.ref === undefined ? [p.value] : [p.value, p.ref]));
    let min = Math.min(...vals);
    let max = Math.max(...vals);
    if (max === min) {
      max += Math.abs(max) * 0.05 || 1;
      min -= Math.abs(min) * 0.05 || 1;
    }
    const x = (i: number) => (points.length === 1 ? W / 2 : (i / (points.length - 1)) * W);
    const y = (v: number) => PAD_Y + (1 - (v - min) / (max - min)) * (H - PAD_Y * 2);
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
    const area = `${line}L${x(points.length - 1).toFixed(1)},${H}L${x(0).toFixed(1)},${H}Z`;
    const refLine = points.some((p) => p.ref !== undefined)
      ? points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.ref ?? p.value).toFixed(1)}`).join("")
      : null;
    return { x, y, line, area, refLine, min, max };
  }, [points]);

  if (!geo || points.length === 0) return null;

  const first = points[0];
  const last = points[points.length - 1];
  const change = last.value - first.value;
  const up = change >= 0;
  const strokeClass = tone === "pnl" ? (up ? "stroke-gain" : "stroke-loss") : "stroke-accent";
  const fillClass = tone === "pnl" ? (up ? "fill-gain" : "fill-loss") : "fill-accent";
  const shown = hover !== null ? points[hover] : last;

  function onMove(clientX: number) {
    const el = svgRef.current;
    if (!el || points.length < 2) return;
    const r = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    setHover(Math.round(ratio * (points.length - 1)));
  }

  return (
    <figure aria-label={label}>
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-muted">
            {label}・{shown.date}
          </div>
          <div className="num text-lg font-semibold">{formatMoney(shown.value, "TWD")}</div>
          {refLabel && shown.ref !== undefined && (
            <div className="num text-xs text-muted">
              {refLabel} {formatMoney(shown.ref, "TWD")}
            </div>
          )}
        </div>
        {hover === null && (
          <div className={`num shrink-0 text-right text-xs ${tone === "pnl" ? (up ? "text-gain" : "text-loss") : "text-muted"}`}>
            期間變化
            <br />
            {formatMoney(change, "TWD", { signed: true })}
          </div>
        )}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-2 h-36 w-full touch-pan-y select-none"
        role="img"
        aria-label={`${label}走勢，${first.date} 到 ${last.date}`}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerDown={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
      >
        <path d={geo.area} className={`${fillClass} opacity-10`} />
        {geo.refLine && <path d={geo.refLine} className="fill-none stroke-muted" strokeWidth={1.25} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
        <path d={geo.line} className={`fill-none ${strokeClass}`} strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {hover !== null && (
          <line x1={geo.x(hover)} x2={geo.x(hover)} y1={0} y2={H} className="stroke-muted" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      <div className="num mt-1 flex justify-between text-[11px] text-muted">
        <span>{first.date}</span>
        <span>{last.date}</span>
      </div>
    </figure>
  );
}
