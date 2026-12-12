/**
 * 重複交易與分期付款的日期、金額計算（純函式）。
 */
import type { InstallmentPlan, ISODate, RecurringRule } from "@/lib/domain/types";
import { currencyScale, dec, type Dec, D, ZERO } from "@/lib/money/decimal";
import { clampedDate } from "@/lib/finance/credit-card";

type Schedule = Pick<RecurringRule, "startDate" | "frequency" | "interval">;

const ymd = (d: ISODate) => [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))] as const;

function addDays(date: ISODate, days: number): ISODate {
  const [y, m, d] = ymd(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 第 n 次（n = 0 為開始日）的日期。每月／每年以開始日的「日」為準並做月底校正。 */
export function occurrenceDate(rule: Schedule, n: number): ISODate {
  const step = Math.max(1, Math.floor(rule.interval || 1)) * n;
  const [y, m, d] = ymd(rule.startDate);
  switch (rule.frequency) {
    case "daily":
      return addDays(rule.startDate, step);
    case "weekly":
      return addDays(rule.startDate, step * 7);
    case "monthly":
      return clampedDate(y, m + step, d);
    case "yearly":
      return clampedDate(y + step, m, d);
  }
}

/** 一次最多補產生的筆數，避免設定錯誤（例如每日、很久以前開始）產生大量資料 */
export const MAX_CATCH_UP = 400;

/**
 * 尚未處理、且日期 ≤ upTo 的各次日期（由舊到新）。
 * 已處理到 lastHandledDate（含）的不再出現；超過 endDate 的不產生。
 */
export function dueOccurrences(
  rule: Pick<RecurringRule, "startDate" | "frequency" | "interval" | "endDate" | "lastHandledDate">,
  upTo: ISODate,
  limit = MAX_CATCH_UP,
): ISODate[] {
  const out: ISODate[] = [];
  const end = rule.endDate && rule.endDate < upTo ? rule.endDate : upTo;
  for (let n = 0; out.length < limit; n++) {
    const date = occurrenceDate(rule, n);
    if (date > end) break;
    if (rule.lastHandledDate && date <= rule.lastHandledDate) continue;
    out.push(date);
  }
  return out;
}

/** 下一次（> after）的日期；已結束時回傳 null */
export function nextOccurrence(
  rule: Pick<RecurringRule, "startDate" | "frequency" | "interval" | "endDate" | "lastHandledDate">,
  after: ISODate,
): ISODate | null {
  const floor = rule.lastHandledDate && rule.lastHandledDate > after ? rule.lastHandledDate : after;
  for (let n = 0; n < 100_000; n++) {
    const date = occurrenceDate(rule, n);
    if (rule.endDate && date > rule.endDate) return null;
    if (date > floor) return date;
  }
  return null;
}

export const FREQUENCY_LABEL: Record<RecurringRule["frequency"], string> = {
  daily: "天",
  weekly: "週",
  monthly: "個月",
  yearly: "年",
};

export function describeSchedule(rule: Pick<RecurringRule, "frequency" | "interval" | "startDate">): string {
  const n = Math.max(1, rule.interval || 1);
  const day = Number(rule.startDate.slice(8, 10));
  const unit = FREQUENCY_LABEL[rule.frequency];
  const every = n === 1 ? { daily: "每天", weekly: "每週", monthly: "每月", yearly: "每年" }[rule.frequency] : `每 ${n} ${unit}`;
  if (rule.frequency === "monthly") return `${every} ${day >= 29 ? `${day} 日（月底校正）` : `${day} 日`}`;
  if (rule.frequency === "yearly") return `${every} ${Number(rule.startDate.slice(5, 7))}/${day}`;
  if (rule.frequency === "weekly") return `${every}${"日一二三四五六"[new Date(rule.startDate + "T00:00:00Z").getUTCDay()]}`;
  return every;
}

// ------------------------------------------------------------------ 分期

export interface InstallmentPeriod {
  n: number; // 第幾期（1 起）
  date: ISODate;
  principal: Dec;
  fee: Dec;
  total: Dec;
}

/** 平均分攤：每期取到幣別最小單位（無條件捨去），尾差放在最後一期 */
function split(total: Dec, periods: number, scale: number): Dec[] {
  const each = total.div(periods).toDecimalPlaces(scale, D.ROUND_DOWN);
  const parts = Array.from({ length: periods }, () => each);
  parts[periods - 1] = total.minus(each.times(periods - 1));
  return parts;
}

export function installmentSchedule(
  plan: Pick<InstallmentPlan, "totalAmount" | "periods" | "fee" | "firstDate">,
  currency = "TWD",
): InstallmentPeriod[] {
  const periods = Math.max(1, Math.floor(plan.periods));
  const scale = currencyScale(currency);
  const p = split(dec(plan.totalAmount), periods, scale);
  const f = split(dec(plan.fee || "0"), periods, scale);
  const [y, m, d] = ymd(plan.firstDate);
  return p.map((principal, i) => ({
    n: i + 1,
    date: clampedDate(y, m + i, d),
    principal,
    fee: f[i],
    total: principal.plus(f[i]),
  }));
}

export interface InstallmentProgress {
  paidPeriods: number;
  remainingPeriods: number;
  /** 未產生各期的本金＋手續費 */
  remainingAmount: Dec;
  remainingPrincipal: Dec;
  remainingFee: Dec;
  /** 第一期的每期金額（含手續費） */
  perPeriod: Dec;
  next: InstallmentPeriod | null;
}

export function installmentProgress(plan: InstallmentPlan, currency = "TWD"): InstallmentProgress {
  const sched = installmentSchedule(plan, currency);
  const rest = plan.status === "active" ? sched.slice(plan.generatedPeriods) : [];
  const sum = (xs: Dec[]) => xs.reduce((s, x) => s.plus(x), ZERO);
  return {
    paidPeriods: Math.min(plan.generatedPeriods, sched.length),
    remainingPeriods: rest.length,
    remainingAmount: sum(rest.map((r) => r.total)),
    remainingPrincipal: sum(rest.map((r) => r.principal)),
    remainingFee: sum(rest.map((r) => r.fee)),
    perPeriod: sched[0].total,
    next: rest[0] ?? null,
  };
}
