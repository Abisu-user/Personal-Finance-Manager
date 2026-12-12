"use client";

import { useMemo, useState } from "react";
import { Delta, FlowBars, ShareList, pct } from "@/components/charts/analysis-charts";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { useAccounts, useAllTransactions, useCategoryMap, useTags } from "@/hooks/use-finance-data";
import {
  accountShares,
  cashflowSeries,
  categoryShares,
  change,
  savingsRate,
  tagShares,
  type FlowBucket,
  type Granularity,
} from "@/lib/finance/analysis";
import { summarizePeriod } from "@/lib/finance/ledger";
import { localDate, monthRange, shiftMonth } from "@/lib/utils/time";
import { Card, Segmented, Stat, dayLabel, shortMonth, txHref } from "./common";

type Period = "month" | "last" | "year" | "12m" | "custom";
const PERIODS: [Period, string][] = [
  ["month", "本月"],
  ["last", "上月"],
  ["year", "今年"],
  ["12m", "近一年"],
  ["custom", "自訂"],
];

function periodRange(p: Period, today: string, custom: { from: string; to: string }) {
  if (p === "month") return monthRange(today);
  if (p === "last") return monthRange(shiftMonth(today, -1));
  if (p === "year") return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  if (p === "12m") return { from: shiftMonth(today, -11), to: monthRange(today).to };
  return custom;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

function defaultGranularity(from: string, to: string): Granularity {
  const days = daysBetween(from, to);
  return days <= 62 ? "day" : days <= 366 * 3 ? "month" : "year";
}

/** 前一段等長期間（整月比整月、整年比整年） */
function previousRange(from: string, to: string) {
  if (monthRange(from).from === from && monthRange(to).to === to) {
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    const pf = shiftMonth(from, -months);
    return { from: pf, to: monthRange(shiftMonth(from, -1)).to };
  }
  const n = daysBetween(from, to);
  const pt = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const pf = new Date(Date.parse(`${pt}T00:00:00Z`) - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from: pf, to: pt };
}

type By = "category" | "account" | "tag";

export function CashflowTab() {
  const today = localDate();
  const txs = useAllTransactions();
  const cats = useCategoryMap();
  const accounts = useAccounts();
  const tags = useTags();
  const [period, setPeriod] = useState<Period>("month");
  const [custom, setCustom] = useState(() => ({ from: shiftMonth(today, -2), to: today }));
  const { from, to } = periodRange(period, today, custom);
  const [gOverride, setG] = useState<Granularity | null>(null);
  const g = gOverride ?? defaultGranularity(from, to);
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [by, setBy] = useState<By>("category");

  const data = useMemo(() => {
    if (!txs) return null;
    const cur = summarizePeriod(txs, from, to);
    const prevR = previousRange(from, to);
    const prev = summarizePeriod(txs, prevR.from, prevR.to);
    return {
      cur,
      prev,
      prevR,
      series: cashflowSeries(txs, from, to, g),
    };
  }, [txs, from, to, g]);

  const shares = useMemo(() => {
    if (!txs || !accounts || !tags) return [];
    if (by === "category") return categoryShares(txs, from, to, kind, cats);
    if (by === "account") return accountShares(txs, from, to, kind, accounts);
    return tagShares(txs, from, to, kind, tags);
  }, [txs, accounts, tags, cats, by, kind, from, to]);

  const formatKey = (b: FlowBucket) => (g === "day" ? dayLabel(b.key) : g === "month" ? (from.slice(0, 4) === to.slice(0, 4) ? shortMonth(b.key) : b.key.replace("-", "/")) : `${b.key} 年`);
  const bucketHref = (b: FlowBucket) => txHref({ from: b.from < from ? from : b.from, to: b.to > to ? to : b.to });
  const shareHref = (id: string) => {
    if (by === "category") return txHref({ from, to, kind, category: id });
    if (id === "none") return txHref({ from, to, kind });
    return txHref({ from, to, kind, [by]: id });
  };

  return (
    <div>
      <Card label="期間">
        <Segmented value={period} onChange={(p) => { setPeriod(p); setG(null); }} options={PERIODS} label="期間" />
        {period === "custom" && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Labeled label="開始日期">
              <input type="date" value={custom.from} max={custom.to} onChange={(e) => { if (e.target.value) { setCustom((c) => ({ ...c, from: e.target.value })); setG(null); } }} className={fieldClass} />
            </Labeled>
            <Labeled label="結束日期">
              <input type="date" value={custom.to} min={custom.from} onChange={(e) => { if (e.target.value) { setCustom((c) => ({ ...c, to: e.target.value })); setG(null); } }} className={fieldClass} />
            </Labeled>
          </div>
        )}
        <p className="num mt-2 text-xs text-muted">
          {from} ～ {to}
        </p>
      </Card>

      <Card title="收支概況">
        {data ? (
          <>
            <div className="grid grid-cols-2 gap-x-3 gap-y-3">
              <Stat label="收入" value={data.cur.income} tone="income" sub={<Delta label="較前期" rate={change(data.cur.income, data.prev.income).rate} />} />
              <Stat label="支出" value={data.cur.expense} sub={<Delta label="較前期" rate={change(data.cur.expense, data.prev.expense).rate} />} />
              <Stat label="結餘" value={data.cur.net} signed />
              <div>
                <div className="text-xs text-muted">儲蓄率</div>
                <div className="num text-base font-semibold">{pct(savingsRate(data.cur))}</div>
              </div>
            </div>
            <p className="num mt-2 text-[11px] text-muted">
              前期：{data.prevR.from} ～ {data.prevR.to}
            </p>
          </>
        ) : (
          <div className="h-24" />
        )}
      </Card>

      <Card
        title="收支趨勢"
        action={
          <div className="w-36">
            <Segmented value={g} onChange={setG} options={[["day", "日"], ["month", "月"], ["year", "年"]]} label="統計方式" />
          </div>
        }
      >
        {data && data.series.length > 0 ? (
          data.series.length > 400 ? (
            <p className="py-6 text-center text-sm text-muted">期間太長，請改用「月」或「年」統計。</p>
          ) : (
            <FlowBars key={`${from}${to}${g}`} buckets={data.series} label="收支趨勢" formatKey={formatKey} hrefFor={bucketHref} />
          )
        ) : null}
      </Card>

      <Card
        title={kind === "expense" ? "支出占比" : "收入占比"}
        action={
          <div className="w-28">
            <Segmented value={kind} onChange={setKind} options={[["expense", "支出"], ["income", "收入"]]} label="收支" />
          </div>
        }
      >
        <div className="mb-3">
          <Segmented value={by} onChange={setBy} options={[["category", "分類"], ["account", "帳戶"], ["tag", "標籤"]]} label="統計依據" />
        </div>
        <ShareList
          items={shares}
          label={`${kind === "expense" ? "支出" : "收入"}依${by === "category" ? "分類" : by === "account" ? "帳戶" : "標籤"}`}
          hrefFor={(it) => shareHref(it.id)}
          tone={kind === "income" ? "income" : undefined}
          empty={`這段期間沒有${kind === "expense" ? "支出" : "收入"}。`}
        />
      </Card>
    </div>
  );
}

