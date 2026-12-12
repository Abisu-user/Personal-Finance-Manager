"use client";

import Link from "next/link";
import { useMemo } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { CategoryIcon } from "@/components/ui/category-icon";
import { Money } from "@/components/ui/money";
import { useAccounts, useAllTransactions } from "@/hooks/use-finance-data";
import { summarizeCard, type CardSummary } from "@/lib/finance/credit-card";
import type { Account } from "@/lib/domain/types";
import { formatDateLabel, localDate } from "@/lib/utils/time";

export default function CardsPage() {
  const accounts = useAccounts();
  const txs = useAllTransactions();
  const today = localDate();
  const cards = useMemo(
    () =>
      (accounts ?? [])
        .filter((a) => a.type === "credit_card" && !a.isArchived)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((a) => ({ card: a, s: summarizeCard(a, txs ?? [], today) })),
    [accounts, txs, today],
  );

  return (
    <div>
      <PageHeader title="信用卡" />
      {accounts && cards.length === 0 && (
        <div className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
          還沒有信用卡帳戶。
          <Link href="/more/accounts?new=1" className="mt-2 block font-semibold text-accent">
            新增信用卡
          </Link>
        </div>
      )}
      <div className="space-y-3">
        {cards.map(({ card, s }) => (
          <CardPanel key={card.id} card={card} s={s} today={today} />
        ))}
      </div>
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        帳單金額依「結帳日」計算：結帳日當天以前的消費屬於上期帳單，之後屬於未出帳。結帳日、繳款日、額度可在「帳戶管理」點信用卡修改。
        刷卡消費請在「新增 → 支出」選這張卡；退款請在記帳列表點原交易按「退款」。
      </p>
    </div>
  );
}

function CardPanel({ card, s, today }: { card: Account; s: CardSummary; today: string }) {
  const cur = card.currency;
  const usedPct =
    s.creditLimit && s.creditLimit.gt(0) ? Math.min(100, Math.max(0, s.owed.div(s.creditLimit).times(100).toNumber())) : null;
  const configured = !!card.creditCard?.statementDay;
  return (
    <section className="rounded-2xl bg-surface p-4" aria-label={card.name}>
      <div className="flex items-center gap-3">
        <CategoryIcon name={card.icon} color={card.color} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{card.name}</div>
          <div className="truncate text-xs text-muted">
            {card.creditCard?.issuer || "信用卡"}
            {configured ? `・每月 ${card.creditCard!.statementDay} 日結帳・${card.creditCard!.dueDay} 日繳款` : "・未設定結帳日（以月底估算）"}
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <Stat label="本期應繳（未繳）" value={<Money value={s.unpaid} currency={cur} className={s.overdue ? "text-danger" : ""} />} />
        <Stat
          label="繳款截止"
          value={
            s.unpaid.gt(0) ? (
              <span className={s.overdue ? "font-semibold text-danger" : ""}>
                {formatDateLabel(s.dueDate, today)}
                {s.overdue && "・已逾期"}
              </span>
            ) : (
              <span className="text-muted">已繳清</span>
            )
          }
        />
        <Stat label={`上期帳單 ${s.lastStatement.slice(5).replace("-", "/")}`} value={<Money value={s.statementBalance} currency={cur} />} />
        <Stat label="結帳後已繳" value={<Money value={s.paidSinceStatement} currency={cur} />} />
        <Stat label={`未出帳 ${s.nextStatement.slice(5).replace("-", "/")} 結`} value={<Money value={s.unbilled} currency={cur} />} />
        <Stat label="目前總欠款" value={<Money value={s.owed} currency={cur} />} />
      </div>

      {s.creditLimit && (
        <div className="mt-4">
          <div className="flex justify-between text-xs text-muted">
            <span>
              可用額度 <Money value={s.available!} currency={cur} />
            </span>
            <span>
              額度 <Money value={s.creditLimit} currency={cur} />
            </span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(usedPct ?? 0)} aria-valuemin={0} aria-valuemax={100} aria-label="額度使用率">
            <div className="h-full rounded-full bg-accent" style={{ width: `${usedPct ?? 0}%` }} />
          </div>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
        <Link
          href={`/add?pay=${card.id}${s.unpaid.gt(0) ? `&amount=${s.unpaid.toFixed()}` : ""}`}
          className="flex h-10 items-center justify-center rounded-xl bg-accent font-semibold text-white"
        >
          繳卡費
        </Link>
        <Link href={`/transactions?account=${card.id}`} className="flex h-10 items-center justify-center rounded-xl bg-surface-2">
          消費紀錄
        </Link>
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-xs text-muted">{label}</div>
      <div className="mt-0.5 truncate">{value}</div>
    </div>
  );
}
