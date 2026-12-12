"use client";

import type { ReactNode } from "react";
import type Decimal from "decimal.js";
import { Money } from "@/components/ui/money";

export function Card({ title, label, children, action }: { title?: string; label?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="mt-3 rounded-2xl bg-surface p-4" aria-label={label ?? title}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  tone,
  signed,
  sub,
}: {
  label: string;
  value: Decimal.Value;
  tone?: "income" | "pnl";
  signed?: boolean;
  sub?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <Money value={value} tone={tone} signed={signed} className="block truncate text-base font-semibold" />
      {sub && <div className="truncate">{sub}</div>}
    </div>
  );
}

/** 分段切換（期間、統計方式等） */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
  label: string;
}) {
  return (
    <div className="flex gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`h-7 min-w-0 flex-1 whitespace-nowrap rounded-lg px-0.5 text-xs ${value === v ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

export const txHref = (p: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  return `/transactions?${q.toString()}`;
};

/** 日期標籤：2026-12-05 → 12/5；2026-12 → 2026 年 12 月 */
export const dayLabel = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
export const monthLabel = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5, 7))} 月`;
export const shortMonth = (m: string) => `${Number(m.slice(5, 7))} 月`;
