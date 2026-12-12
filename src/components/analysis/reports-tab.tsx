"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Delta, FlowBars, ShareList, pct } from "@/components/charts/analysis-charts";
import { Money } from "@/components/ui/money";
import { useAllTransactions, useCategoryMap } from "@/hooks/use-finance-data";
import { monthlyReport, yearlyReport, type Change } from "@/lib/finance/analysis";
import { displayAmount } from "@/lib/finance/ledger";
import { localDate, monthRange, shiftMonth } from "@/lib/utils/time";
import { Card, Segmented, dayLabel, monthLabel, shortMonth, txHref } from "./common";

function Stepper({ label, onPrev, onNext, nextDisabled }: { label: string; onPrev: () => void; onNext: () => void; nextDisabled: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <button type="button" onClick={onPrev} className="rounded-xl bg-surface-2 p-2" aria-label="上一期">
        <ChevronLeft size={16} />
      </button>
      <span className="text-sm font-semibold" aria-live="polite">
        {label}
      </span>
      <button type="button" onClick={onNext} disabled={nextDisabled} className="rounded-xl bg-surface-2 p-2 disabled:opacity-40" aria-label="下一期">
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

function Compare({ title, c, tone }: { title: string; c: { lm: Change; ly?: Change }; tone?: "income" }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{title}</div>
      <Money value={c.lm.current} tone={tone} signed={title === "結餘"} className="block truncate text-base font-semibold" />
      <div className="flex flex-col">
        <Delta label={c.ly ? "較上月" : "較去年"} rate={c.lm.rate} />
        {c.ly && <Delta label="較去年同月" rate={c.ly.rate} />}
      </div>
    </div>
  );
}

export function ReportsTab() {
  const today = localDate();
  const txs = useAllTransactions();
  const cats = useCategoryMap();
  const [mode, setMode] = useState<"month" | "year">("month");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(today.slice(0, 4));

  const m = useMemo(() => (txs && mode === "month" ? monthlyReport(txs, month, cats, today) : null), [txs, mode, month, cats, today]);
  const y = useMemo(() => (txs && mode === "year" ? yearlyReport(txs, year, cats) : null), [txs, mode, year, cats]);

  return (
    <div>
      <Card label="報表期間">
        <Segmented value={mode} onChange={setMode} options={[["month", "月報"], ["year", "年報"]]} label="報表種類" />
        <div className="mt-3">
          {mode === "month" ? (
            <Stepper
              label={monthLabel(month)}
              onPrev={() => setMonth(shiftMonth(`${month}-01`, -1).slice(0, 7))}
              onNext={() => setMonth(shiftMonth(`${month}-01`, 1).slice(0, 7))}
              nextDisabled={month >= today.slice(0, 7)}
            />
          ) : (
            <Stepper
              label={`${year} 年`}
              onPrev={() => setYear(String(Number(year) - 1))}
              onNext={() => setYear(String(Number(year) + 1))}
              nextDisabled={year >= today.slice(0, 4)}
            />
          )}
        </div>
      </Card>

      {m && (
        <>
          <Card title={`${monthLabel(m.month)}收支`}>
            <div className="grid grid-cols-3 gap-2">
              <Compare title="收入" tone="income" c={{ lm: m.vsLastMonth.income, ly: m.vsLastYear.income }} />
              <Compare title="支出" c={{ lm: m.vsLastMonth.expense, ly: m.vsLastYear.expense }} />
              <Compare title="結餘" c={{ lm: m.vsLastMonth.net, ly: m.vsLastYear.net }} />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-xs">
              <div>
                <dt className="text-muted">儲蓄率</dt>
                <dd className="num font-semibold">{pct(m.savingsRate)}</dd>
              </div>
              <div>
                <dt className="text-muted">平均每日支出</dt>
                <dd>
                  <Money value={m.dailyAverage} className="font-semibold" />
                </dd>
              </div>
              <div>
                <dt className="text-muted">收支筆數</dt>
                <dd className="num font-semibold">{m.count}</dd>
              </div>
            </dl>
          </Card>

          <Card title="每日收支">
            <FlowBars
              key={m.month}
              buckets={m.daily}
              label="每日收支"
              formatKey={(b) => dayLabel(b.key)}
              hrefFor={(b) => txHref({ from: b.from, to: b.to })}
            />
          </Card>

          <Card title="支出分類">
            <ShareList items={m.expenseByCategory} label="本月支出分類" hrefFor={(it) => txHref({ from: m.from, to: m.to, kind: "expense", category: it.id })} empty="這個月沒有支出。" />
          </Card>

          <Card title="收入分類">
            <ShareList items={m.incomeByCategory} label="本月收入分類" tone="income" hrefFor={(it) => txHref({ from: m.from, to: m.to, kind: "income", category: it.id })} empty="這個月沒有收入。" />
          </Card>

          <Card title="最大筆支出">
            {m.largest.length ? (
              <ul className="divide-y divide-line">
                {m.largest.map((t) => (
                  <li key={t.id}>
                    <Link href={txHref({ from: t.occurredDate, to: t.occurredDate })} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <span className="min-w-0 truncate">
                        <span className="num mr-2 text-xs text-muted">{dayLabel(t.occurredDate)}</span>
                        {t.title || cats.get(t.entries.find((e) => e.categoryId)?.categoryId ?? "")?.name || "支出"}
                      </span>
                      <Money value={displayAmount(t).amount} className="shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">這個月沒有支出。</p>
            )}
          </Card>
        </>
      )}

      {y && (
        <>
          <Card title={`${y.year} 年收支`}>
            <div className="grid grid-cols-3 gap-2">
              <Compare title="收入" tone="income" c={{ lm: y.vsLastYear.income }} />
              <Compare title="支出" c={{ lm: y.vsLastYear.expense }} />
              <Compare title="結餘" c={{ lm: y.vsLastYear.net }} />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-xs">
              <div>
                <dt className="text-muted">儲蓄率</dt>
                <dd className="num font-semibold">{pct(y.savingsRate)}</dd>
              </div>
              <div>
                <dt className="text-muted">平均每月支出</dt>
                <dd>
                  <Money value={y.monthlyAverageExpense} className="font-semibold" />
                </dd>
              </div>
              <div>
                <dt className="text-muted">支出最高月份</dt>
                <dd className="num font-semibold">{y.highestExpenseMonth ? shortMonth(y.highestExpenseMonth.key) : "—"}</dd>
              </div>
            </dl>
          </Card>

          <Card title="每月收支">
            <FlowBars
              key={y.year}
              buckets={y.months}
              label="每月收支"
              formatKey={(b) => shortMonth(b.key)}
              hrefFor={(b) => txHref({ from: b.from, to: b.to })}
            />
            <div className="mt-3 overflow-x-auto">
              <table className="num w-full text-right text-xs">
                <thead className="text-muted">
                  <tr>
                    <th className="py-1 text-left font-normal">月份</th>
                    <th className="py-1 font-normal">收入</th>
                    <th className="py-1 font-normal">支出</th>
                    <th className="py-1 font-normal">結餘</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {y.months.map((b) => (
                    <tr key={b.key}>
                      <td className="py-1.5 text-left">
                        <Link href={txHref(monthRange(`${b.key}-01`))} className="underline-offset-2 hover:underline">
                          {shortMonth(b.key)}
                        </Link>
                      </td>
                      <td><Money value={b.income} tone="income" /></td>
                      <td><Money value={b.expense} /></td>
                      <td><Money value={b.net} signed /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="支出分類">
            <ShareList items={y.expenseByCategory} label="全年支出分類" hrefFor={(it) => txHref({ from: `${y.year}-01-01`, to: `${y.year}-12-31`, kind: "expense", category: it.id })} empty="這一年沒有支出。" />
          </Card>
          <Card title="收入分類">
            <ShareList items={y.incomeByCategory} label="全年收入分類" tone="income" hrefFor={(it) => txHref({ from: `${y.year}-01-01`, to: `${y.year}-12-31`, kind: "income", category: it.id })} empty="這一年沒有收入。" />
          </Card>
        </>
      )}
    </div>
  );
}
