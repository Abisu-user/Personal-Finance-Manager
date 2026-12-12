"use client";

import Link from "next/link";
import { useMemo } from "react";
import { AlertCircle, CalendarClock, CreditCard, Repeat } from "lucide-react";
import { PendingList } from "@/components/scheduled/pending-list";
import { Money } from "@/components/ui/money";
import { useAccounts, useAllTransactions, useInstallmentPlans, useRecurringRules } from "@/hooks/use-finance-data";
import { pendingOccurrences } from "@/lib/db/scheduled";
import { buildReminders } from "@/lib/finance/reminders";
import { formatDateLabel, localDate } from "@/lib/utils/time";

const ICON = { card: CreditCard, recurring: Repeat, installment: CalendarClock };

/** 首頁提醒：待確認的重複交易、7 天內到期的繳款與自動記帳。沒有項目時不顯示。 */
export function Reminders() {
  const accounts = useAccounts();
  const txs = useAllTransactions();
  const rules = useRecurringRules();
  const plans = useInstallmentPlans();
  const today = localDate();
  const pending = useMemo(() => pendingOccurrences(rules ?? [], today), [rules, today]);
  const items = useMemo(
    () =>
      accounts && txs && rules && plans
        ? buildReminders({ accounts, transactions: txs, rules: rules.filter((r) => !pending.some((p) => p.rule.id === r.id)), plans }, today)
        : [],
    [accounts, txs, rules, plans, pending, today],
  );
  if (!pending.length && !items.length) return null;

  return (
    <section aria-label="提醒" className="mt-5">
      <h2 className="mb-2 px-1 text-sm font-semibold">提醒</h2>
      {pending.length > 0 && <PendingList items={pending} />}
      {items.length > 0 && (
        <ul className={`divide-y divide-line overflow-hidden rounded-2xl bg-surface ${pending.length ? "mt-2" : ""}`}>
          {items.map((r) => {
            const Icon = r.overdue ? AlertCircle : ICON[r.kind];
            return (
              <li key={r.key}>
                <Link href={r.href} className="flex items-center gap-3 px-4 py-3">
                  <Icon size={18} className={`shrink-0 ${r.overdue ? "text-danger" : "text-muted"}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{r.title}</div>
                    <div className={`truncate text-xs ${r.overdue ? "text-danger" : "text-muted"}`}>
                      {formatDateLabel(r.date, today)}・{r.detail}
                    </div>
                  </div>
                  <Money value={r.amount} currency={r.currency} className="shrink-0 text-sm" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
