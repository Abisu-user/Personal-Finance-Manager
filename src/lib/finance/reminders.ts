/**
 * 首頁提醒：7 天內到期的信用卡繳款、重複交易、分期付款（純函式）。
 * 只在 App 開啟時顯示，不保證 App 關閉時能通知（見 docs/PROGRESS.md）。
 */
import type { Account, InstallmentPlan, ISODate, RecurringRule, Transaction } from "@/lib/domain/types";
import { summarizeCard } from "@/lib/finance/credit-card";
import { installmentProgress, nextOccurrence } from "@/lib/finance/recurring";
import type { Dec } from "@/lib/money/decimal";

export interface Reminder {
  key: string;
  kind: "card" | "recurring" | "installment";
  title: string;
  detail: string;
  date: ISODate;
  amount: Dec | string;
  currency: string;
  href: string;
  overdue: boolean;
}

function addDays(date: ISODate, days: number): ISODate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function buildReminders(
  p: { accounts: Account[]; transactions: Transaction[]; rules: RecurringRule[]; plans: InstallmentPlan[] },
  today: ISODate,
  horizonDays = 7,
): Reminder[] {
  const until = addDays(today, horizonDays);
  const out: Reminder[] = [];
  const accById = new Map(p.accounts.map((a) => [a.id, a]));

  for (const a of p.accounts) {
    if (a.type !== "credit_card" || a.deletedAt || a.isArchived) continue;
    const s = summarizeCard(a, p.transactions, today);
    if (!s.unpaid.gt(0) || s.dueDate > until) continue;
    out.push({
      key: `card:${a.id}`,
      kind: "card",
      title: `${a.name} 繳款`,
      detail: s.overdue ? "已超過繳款截止日" : "信用卡繳款截止",
      date: s.dueDate,
      amount: s.unpaid,
      currency: a.currency,
      href: "/more/cards",
      overdue: s.overdue,
    });
  }

  for (const r of p.rules) {
    if (r.deletedAt || r.isPaused) continue;
    const next = nextOccurrence(r, today);
    if (!next || next > until) continue;
    out.push({
      key: `rule:${r.id}`,
      kind: "recurring",
      title: r.title || "重複交易",
      detail: r.autoCreate ? "將自動記帳" : "到期後需確認",
      date: next,
      amount: r.amount,
      currency: accById.get(r.accountId)?.currency ?? "TWD",
      href: "/more/recurring",
      overdue: false,
    });
  }

  for (const plan of p.plans) {
    if (plan.deletedAt || plan.status !== "active") continue;
    const cur = accById.get(plan.accountId)?.currency ?? "TWD";
    const next = installmentProgress(plan, cur).next;
    if (!next || next.date <= today || next.date > until) continue;
    out.push({
      key: `plan:${plan.id}`,
      kind: "installment",
      title: `${plan.title} 第 ${next.n}/${plan.periods} 期`,
      detail: "分期付款將自動記帳",
      date: next.date,
      amount: next.total,
      currency: cur,
      href: "/more/installments",
      overdue: false,
    });
  }

  return out.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.date.localeCompare(b.date));
}
