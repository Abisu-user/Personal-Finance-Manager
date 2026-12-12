/**
 * 信用卡帳單週期計算（純函式）。
 *
 * 週期規則：
 * - 結帳日 D：每月第 D 天結帳；該月沒有 D 日（例如 31 日遇到 2 月）時以月底結帳。
 * - 一期帳單包含「上次結帳日之後（不含）到本次結帳日（含）」發生的交易。
 * - 繳款截止日：本次結帳日之後、第一個「繳款日」（同樣以月底校正）。
 *
 * 金額一律以「欠款為正」呈現（帳戶內部負債為負數）。
 */
import type { Account, ISODate, Transaction } from "@/lib/domain/types";
import { dec, sum, type Dec } from "@/lib/money/decimal";

const pad = (n: number) => String(n).padStart(2, "0");

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 某年某月的第 day 天，超過月底時取月底 */
export function clampedDate(year: number, month: number, day: number): ISODate {
  // 正規化月份（可傳入 0 或 13）
  const y = year + Math.floor((month - 1) / 12);
  const m = ((((month - 1) % 12) + 12) % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(day, daysInMonth(y, m)))}`;
}

function ym(date: ISODate): [number, number] {
  return [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
}

/** 最近一次（≤ ref）的結帳日 */
export function lastStatementDate(ref: ISODate, statementDay: number): ISODate {
  const [y, m] = ym(ref);
  const thisMonth = clampedDate(y, m, statementDay);
  return thisMonth <= ref ? thisMonth : clampedDate(y, m - 1, statementDay);
}

/** 下一次（> ref）的結帳日 */
export function nextStatementDate(ref: ISODate, statementDay: number): ISODate {
  const [y, m] = ym(ref);
  const thisMonth = clampedDate(y, m, statementDay);
  return thisMonth > ref ? thisMonth : clampedDate(y, m + 1, statementDay);
}

/** 結帳日之後第一個繳款日 */
export function dueDateFor(statementDate: ISODate, dueDay: number): ISODate {
  const [y, m] = ym(statementDate);
  const sameMonth = clampedDate(y, m, dueDay);
  return sameMonth > statementDate ? sameMonth : clampedDate(y, m + 1, dueDay);
}

export interface CardSummary {
  /** 目前總欠款 */
  owed: Dec;
  /** 上期帳單金額（最近一次結帳日當天的欠款） */
  statementBalance: Dec;
  /** 結帳後已繳款（繳卡費） */
  paidSinceStatement: Dec;
  /** 尚未繳清的帳單金額 */
  unpaid: Dec;
  /** 未出帳：結帳日之後的消費（扣除退款），不含繳款 */
  unbilled: Dec;
  /** 本期消費：結帳日之後的消費總額（不扣退款） */
  cycleSpending: Dec;
  creditLimit: Dec | null;
  /** 可用額度（未設定額度時為 null） */
  available: Dec | null;
  lastStatement: ISODate;
  nextStatement: ISODate;
  /** 上期帳單的繳款截止日 */
  dueDate: ISODate;
  /** 上期帳單是否已逾期未繳清 */
  overdue: boolean;
}

/**
 * 信用卡摘要。transactions 可傳入全部交易（會自動篩選此卡、略過已刪除）。
 * 未設定結帳日時以每月月底結帳、次月 15 日繳款估算。
 */
export function summarizeCard(card: Account, transactions: Transaction[], today: ISODate): CardSummary {
  const statementDay = card.creditCard?.statementDay ?? 31;
  const dueDay = card.creditCard?.dueDay ?? 15;
  const lastStatement = lastStatementDate(today, statementDay);
  const nextStatement = nextStatementDate(today, statementDay);
  const dueDate = dueDateFor(lastStatement, dueDay);

  // 期初欠款以期初日期計入
  let owedAtStatement = card.openingDate <= lastStatement ? dec(card.openingBalance) : dec(0);
  let owedNow = dec(card.openingBalance);
  const paid: Dec[] = [];
  const spent: Dec[] = [];
  const credits: Dec[] = [];

  for (const t of transactions) {
    if (t.deletedAt) continue;
    for (const e of t.entries) {
      if (e.role !== "account" || e.accountId !== card.id) continue;
      const debt = dec(e.amount).neg(); // 欠款增加為正
      owedNow = owedNow.plus(debt);
      if (t.occurredDate <= lastStatement) {
        owedAtStatement = owedAtStatement.plus(debt);
        continue;
      }
      if (t.kind === "card_payment" || t.kind === "transfer") {
        if (debt.lt(0)) paid.push(debt.neg());
        else spent.push(debt); // 從信用卡轉出（例如預借現金）
      } else if (debt.gt(0)) spent.push(debt);
      else credits.push(debt.neg()); // 退款、餘額調整
    }
  }

  const statementBalance = owedAtStatement.gt(0) ? owedAtStatement : dec(0);
  const paidSinceStatement = sum(paid);
  const unpaidRaw = statementBalance.minus(paidSinceStatement);
  const unpaid = unpaidRaw.gt(0) ? unpaidRaw : dec(0);
  const cycleSpending = sum(spent);
  const unbilled = cycleSpending.minus(sum(credits));
  const limit = card.creditCard?.creditLimit ? dec(card.creditCard.creditLimit) : null;
  const usable = limit && limit.gt(0) ? limit : null;

  return {
    owed: owedNow,
    statementBalance,
    paidSinceStatement,
    unpaid,
    unbilled,
    cycleSpending,
    creditLimit: usable,
    available: usable ? usable.minus(owedNow) : null,
    lastStatement,
    nextStatement,
    dueDate,
    overdue: unpaid.gt(0) && today > dueDate,
  };
}
