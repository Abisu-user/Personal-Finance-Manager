import type { Dec } from "@/lib/money/decimal";

/** 報酬率顯示：+1.23%（保留兩位小數） */
export function formatPct(rate: Dec | null): string {
  if (!rate) return "—";
  const v = rate.times(100);
  return `${v.gt(0) ? "+" : ""}${v.toFixed(2)}%`;
}
