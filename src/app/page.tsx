"use client";

import Link from "next/link";
import { ChevronRight, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { CategoryIcon } from "@/components/ui/category-icon";
import { Money } from "@/components/ui/money";
import { Reminders } from "@/components/scheduled/reminders";
import { BackupReminder } from "@/components/data/backup-reminder";
import { NetWorthTrend } from "@/components/charts/trends";
import { TransactionRow } from "@/components/transactions/transaction-row";
import { useAccounts, useBalances, useCategoryMap, useTransactionsInRange, usePortfolio } from "@/hooks/use-finance-data";
import { computeNetWorth, isLiability, summarizePeriod } from "@/lib/finance/ledger";
import { ZERO } from "@/lib/money/decimal";
import { localDate, monthRange } from "@/lib/utils/time";

export default function HomePage() {
  const today = localDate();
  const { from, to } = monthRange(today);
  const accounts = useAccounts();
  const balances = useBalances();
  const txs = useTransactionsInRange(from, to);
  const cats = useCategoryMap();

  const summary = txs ? summarizePeriod(txs, from, to) : null;
  const portfolio = usePortfolio();
  const base = accounts && balances ? computeNetWorth(accounts, balances, {}) : null;
  // 淨資產計入投資市值（尚無價格的持股以成本計）
  const invest = portfolio?.marketValue ?? ZERO;
  const net =
    base && portfolio
      ? { ...base, totalAssets: base.totalAssets.plus(invest), netWorth: base.netWorth.plus(invest) }
      : null;

  const topExpense = summary
    ? [...summary.byCategory.entries()]
        .filter(([, v]) => v.kind === "expense" && v.amount.gt(0))
        .sort((a, b) => b[1].amount.cmp(a[1].amount))
        .slice(0, 5)
    : [];

  const month = Number(today.slice(5, 7));
  const loading = !accounts || !summary || !net;
  const income = summary?.income ?? ZERO;
  const expense = summary?.expense ?? ZERO;
  const flowTotal = income.plus(expense);
  const incomeShare = flowTotal.isZero() ? 50 : income.div(flowTotal).times(100).toNumber();

  if (accounts && accounts.length === 0) return <FirstRun />;

  return (
    <div>
      <PageHeader title={`${month} 月`} />

      {/* 本月收支帳條 */}
      <section aria-label="本月收支" className="rounded-2xl bg-surface p-4">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-muted">
            本月結餘
            <Link href="/analysis" className="ml-2 text-xs text-accent">
              分析
            </Link>
          </span>
          {loading ? <Skeleton w="w-24" /> : <Money value={summary!.net} signed className="text-2xl font-semibold" />}
        </div>
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden>
          {!flowTotal.isZero() && (
            <>
              <div className="bg-income" style={{ width: `${incomeShare}%` }} />
              <div className="bg-ink/70" style={{ width: `${100 - incomeShare}%` }} />
            </>
          )}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div>
            <dt className="text-muted">收入</dt>
            <dd>{loading ? <Skeleton /> : <Money value={income} tone="income" className="font-medium" />}</dd>
          </div>
          <div className="text-right">
            <dt className="text-muted">支出</dt>
            <dd>{loading ? <Skeleton /> : <Money value={expense} className="font-medium" />}</dd>
          </div>
        </dl>
      </section>

      {/* 淨資產 */}
      <section aria-label="資產負債" className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-2xl bg-line text-sm">
        {[
          { label: "淨資產", v: net?.netWorth, strong: true },
          { label: "總資產", v: net?.totalAssets },
          { label: "總負債", v: net?.totalLiabilities },
        ].map((x) => (
          <div key={x.label} className="bg-surface px-3 py-3">
            <div className="text-xs text-muted">{x.label}</div>
            {x.v ? (
              <Money value={x.v} className={`mt-0.5 block truncate ${x.strong ? "font-semibold" : ""}`} />
            ) : (
              <Skeleton />
            )}
          </div>
        ))}
      </section>
      {net && portfolio && portfolio.positions.some((x) => x.holding?.quantity.gt(0)) && (
        <Link href="/investments" className="mt-2 block px-1 text-xs text-muted">
          總資產含投資市值 <Money value={invest} />
          {portfolio.unpriced.length > 0 && `（${portfolio.unpriced.map((a) => a.symbol).join("、")} 尚無價格，以成本計）`}
        </Link>
      )}
      {net && net.missingRates.length > 0 && (
        <p className="mt-2 text-xs text-muted">
          {net.missingRates.join("、")} 帳戶尚無匯率，暫未計入淨資產（匯率功能之後加入）。
        </p>
      )}

      <NetWorthTrend />

      <BackupReminder />
      <Reminders />

      {/* 帳戶 */}
      <SectionTitle title="帳戶" href="/more/accounts" />
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {accounts
          ?.filter((a) => !a.isArchived && !a.hiddenOnDashboard)
          .map((a) => {
            const bal = balances?.get(a.id) ?? ZERO;
            const liab = isLiability(a);
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-3">
                <CategoryIcon name={a.icon} color={a.color} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{a.name}</div>
                  {liab && <div className="text-xs text-muted">未繳款</div>}
                </div>
                <Money value={liab ? bal.neg() : bal} currency={a.currency} className="text-sm" />
              </li>
            );
          })}
      </ul>

      {/* 支出分類 */}
      {topExpense.length > 0 && (
        <>
          <SectionTitle title="本月支出分類" />
          <ul className="space-y-3 rounded-2xl bg-surface p-4">
            {topExpense.map(([id, v]) => {
              const c = cats.get(id);
              const pct = expense.isZero() ? 0 : v.amount.div(expense).times(100).toNumber();
              return (
                <li key={id} className="flex items-center gap-3">
                  <CategoryIcon name={c?.icon ?? ""} color={c?.color} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between text-sm">
                      <span className="truncate">{c?.name ?? "未知分類"}</span>
                      <Money value={v.amount} />
                    </div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: c?.color }} />
                      </div>
                      <span className="num w-10 text-right text-xs text-muted">{pct.toFixed(0)}%</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* 最近交易 */}
      <SectionTitle title="最近交易" href="/transactions" />
      {txs && txs.length === 0 ? (
        <div className="rounded-2xl bg-surface px-4 py-8 text-center text-sm text-muted">
          本月還沒有記帳。
          <Link href="/add" className="mt-3 block font-medium text-accent">
            記下第一筆
          </Link>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
          {txs?.slice(0, 6).map((t) => (
            <TransactionRow key={t.id} tx={t} categories={cats} accounts={accounts ?? []} showDate />
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionTitle({ title, href }: { title: string; href?: string }) {
  return (
    <div className="mt-6 mb-2 flex items-center justify-between px-1">
      <h2 className="text-sm font-semibold">{title}</h2>
      {href && (
        <Link href={href} className="flex items-center text-xs text-muted">
          全部
          <ChevronRight size={14} />
        </Link>
      )}
    </div>
  );
}

function Skeleton({ w = "w-16" }: { w?: string }) {
  return <span className={`mt-1 inline-block h-4 ${w} animate-pulse rounded bg-surface-2`} />;
}

function FirstRun() {
  return (
    <div className="flex min-h-[70dvh] flex-col justify-center">
      <h1 className="text-2xl font-semibold tracking-tight">開始記帳</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
        先建立一個帳戶，例如錢包裡的現金或常用的銀行帳戶。資料只會存在這台裝置上，不需要登入。
      </p>
      <Link
        href="/more/accounts?new=1"
        className="mt-6 inline-flex h-11 w-fit items-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-white"
      >
        <Plus size={18} />
        建立第一個帳戶
      </Link>
    </div>
  );
}
