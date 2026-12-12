"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Money } from "@/components/ui/money";
import type { FlowBucket, ShareItem } from "@/lib/finance/analysis";
import { formatMoney } from "@/lib/money/decimal";

/** 百分比顯示：0.1234 → 12.3% */
export const pct = (v: number | null, signed = false) =>
  v === null ? "—" : `${signed && v > 0 ? "+" : ""}${(v * 100).toFixed(Math.abs(v) >= 0.1 ? 1 : 2).replace(/\.?0+$/, "")}%`;

/** 備用色（分類沒有顏色時） */
const PALETTE = ["#0f7a68", "#2f5bd3", "#d97706", "#b4476b", "#7c3aed", "#0891b2", "#65a30d", "#78716c"];
export const colorAt = (i: number, c?: string) => c || PALETTE[i % PALETTE.length];

/**
 * 收支長條圖：每個區間一組（收入、支出）。點一下顯示該區間數值與「查看交易」。
 * 以 HTML 按鈕組成，螢幕閱讀器可逐一讀出，手機點選範圍也較大。
 */
export function FlowBars({
  buckets,
  label,
  formatKey,
  hrefFor,
  show = "both",
}: {
  buckets: FlowBucket[];
  label: string;
  formatKey: (b: FlowBucket) => string;
  hrefFor: (b: FlowBucket) => string;
  show?: "both" | "expense";
}) {
  const [sel, setSel] = useState<number | null>(null);
  const max = Math.max(1, ...buckets.map((b) => Math.max(show === "both" ? b.income.toNumber() : 0, b.expense.toNumber())));
  const empty = buckets.every((b) => b.income.isZero() && b.expense.isZero());
  const picked = sel !== null ? buckets[sel] : null;
  const dense = buckets.length > 16;

  return (
    <figure aria-label={label}>
      <div className="min-h-[3.25rem] text-xs" aria-live="polite">
        {picked ? (
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium">{formatKey(picked)}</div>
              <div className="num text-muted">
                {show === "both" && (
                  <>
                    收入 <span className="text-income">{formatMoney(picked.income, "TWD")}</span>・
                  </>
                )}
                支出 {formatMoney(picked.expense, "TWD")}
                {show === "both" && <>・結餘 {formatMoney(picked.net, "TWD", { signed: true })}</>}
              </div>
            </div>
            <Link href={hrefFor(picked)} className="shrink-0 rounded-lg bg-surface-2 px-2.5 py-1.5 font-medium">
              查看交易
            </Link>
          </div>
        ) : (
          <div className="text-muted">{empty ? "這段期間沒有收支紀錄。" : "點選長條查看該期間的金額與交易。"}</div>
        )}
      </div>
      <div className="mt-1 flex h-36 items-end gap-px border-b border-line" role="group" aria-label={label}>
        {buckets.map((b, i) => {
          const inc = b.income.toNumber();
          const exp = Math.max(0, b.expense.toNumber());
          return (
            <button
              key={b.key}
              type="button"
              onClick={() => setSel(sel === i ? null : i)}
              aria-pressed={sel === i}
              aria-label={`${formatKey(b)}，${show === "both" ? `收入 ${formatMoney(b.income, "TWD")}，` : ""}支出 ${formatMoney(b.expense, "TWD")}`}
              className={`flex h-full min-w-0 flex-1 items-end justify-center gap-px rounded-t ${sel === i ? "bg-surface-2" : ""}`}
            >
              {show === "both" && <span className="w-full max-w-3 rounded-t-sm bg-income" style={{ height: `${(Math.max(0, inc) / max) * 100}%` }} />}
              <span className="w-full max-w-3 rounded-t-sm bg-ink/70" style={{ height: `${(exp / max) * 100}%` }} />
            </button>
          );
        })}
      </div>
      <div className="num mt-1 flex justify-between text-[11px] text-muted">
        <span>{formatKey(buckets[0])}</span>
        {!dense && buckets.length > 2 && <span>{formatKey(buckets[Math.floor(buckets.length / 2)])}</span>}
        <span>{formatKey(buckets[buckets.length - 1])}</span>
      </div>
      {show === "both" && (
        <figcaption className="mt-1 flex gap-3 text-[11px] text-muted">
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-sm bg-income" aria-hidden />
            收入
          </span>
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-sm bg-ink/70" aria-hidden />
            支出
          </span>
        </figcaption>
      )}
    </figure>
  );
}

/** 占比堆疊條（整體比例一眼看出） */
export function StackBar({ items, label }: { items: { name: string; share: number; color?: string }[]; label: string }) {
  const shown = items.filter((x) => x.share > 0);
  if (!shown.length) return null;
  return (
    <div className="flex h-3 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${label}：${shown.map((x) => `${x.name} ${pct(x.share)}`).join("、")}`}>
      {shown.map((x, i) => (
        <span key={x.name + i} style={{ width: `${x.share * 100}%`, background: colorAt(i, x.color) }} />
      ))}
    </div>
  );
}

/**
 * 占比列表：名稱、比例條、金額、百分比。整列可點（查看對應交易）；有子項目時可展開。
 */
export function ShareList({
  items,
  label,
  hrefFor,
  empty = "這段期間沒有資料。",
  tone,
}: {
  items: ShareItem[];
  label: string;
  /** 回傳 undefined 表示該項不可點 */
  hrefFor?: (item: ShareItem) => string | undefined;
  empty?: string;
  tone?: "income";
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (!items.length) return <p className="py-6 text-center text-sm text-muted">{empty}</p>;
  const toggle = (id: string) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  return (
    <div>
      <StackBar items={items} label={label} />
      <ul className="mt-3 divide-y divide-line" aria-label={label}>
        {items.map((it, i) => {
          const color = colorAt(i, it.color);
          const expanded = open.has(it.id);
          const href = hrefFor?.(it);
          const Row = (
            <>
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm">{it.name}</span>
                  <Money value={it.amount} tone={tone} className="shrink-0 text-sm" />
                </span>
                <span className="mt-1 flex items-center gap-2">
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                    <span className="block h-full rounded-full" style={{ width: `${it.share * 100}%`, background: color }} />
                  </span>
                  <span className="num w-12 shrink-0 text-right text-[11px] text-muted">{pct(it.share)}</span>
                </span>
                {it.count > 0 && <span className="text-[11px] text-muted">{it.count} 筆</span>}
              </span>
            </>
          );
          return (
            <li key={it.id}>
              <div className="flex items-center gap-1">
                {href ? (
                  <Link href={href} className="flex min-w-0 flex-1 items-center gap-3 py-2.5" aria-label={`${it.name} ${formatMoney(it.amount, "TWD")}，${pct(it.share)}，查看交易`}>
                    {Row}
                  </Link>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-3 py-2.5">{Row}</div>
                )}
                {it.children?.length ? (
                  <button type="button" onClick={() => toggle(it.id)} aria-expanded={expanded} aria-label={`${expanded ? "收合" : "展開"}${it.name}的子分類`} className="rounded-lg p-1.5 text-muted">
                    {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                ) : null}
              </div>
              {expanded && it.children && (
                <ul className="mb-2 ml-5 space-y-1 border-l border-line pl-3">
                  {it.children.map((c) => (
                    <li key={c.id} className="flex items-baseline justify-between gap-2 text-xs">
                      {hrefFor?.(c) && !c.id.endsWith(":self") ? (
                        <Link href={hrefFor(c)!} className="min-w-0 truncate underline-offset-2 hover:underline">
                          {c.name}
                        </Link>
                      ) : (
                        <span className="min-w-0 truncate">{c.name}</span>
                      )}
                      <span className="num shrink-0 text-muted">
                        {formatMoney(c.amount, "TWD")}・{pct(c.share)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 數字變化：+12.3%（支出增加以中性色，避免與漲跌色混淆） */
export function Delta({ rate, label }: { rate: number | null; label: string }) {
  if (rate === null) return <span className="text-[11px] text-muted">{label}：—</span>;
  return (
    <span className="num text-[11px] text-muted">
      {label} {pct(rate, true)}
    </span>
  );
}
