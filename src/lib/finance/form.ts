/**
 * 把既有交易還原成表單欄位（編輯、複製用）。純函式。
 * 只支援一般記帳建立的交易：收入、支出、轉帳、繳卡費。
 */
import type { Transaction } from "@/lib/domain/types";
import { dec, toStr, ZERO } from "@/lib/money/decimal";

export type FormMode = "expense" | "income" | "transfer";

export interface TransactionFormValues {
  mode: FormMode;
  amount: string;
  accountId: string;
  toAccountId: string;
  /** 跨幣別轉帳的轉入金額；同幣別為空字串 */
  amountIn: string;
  fee: string;
  categoryId: string;
  title: string;
  note: string;
  tagIds: string[];
  date: string;
  time: string;
}

export function editableMode(t: Transaction): FormMode | null {
  if (t.investmentTradeId) return null;
  if (t.kind === "income" || t.kind === "expense") return t.kind;
  if (t.kind === "transfer" || t.kind === "card_payment") return "transfer";
  return null;
}

export function transactionToForm(t: Transaction): TransactionFormValues | null {
  const mode = editableMode(t);
  if (!mode) return null;
  const base = {
    mode,
    title: t.title,
    note: t.note,
    tagIds: [...t.tagIds],
    date: t.occurredDate,
    time: t.occurredAt.slice(11, 16),
    toAccountId: "",
    amountIn: "",
    fee: "",
    categoryId: "",
  };
  const accountEntries = t.entries.filter((e) => e.role === "account");
  if (mode !== "transfer") {
    const pnl = t.entries.find((e) => e.role === mode);
    const acc = accountEntries[0];
    if (!pnl || !acc?.accountId) return null;
    return { ...base, amount: toStr(dec(pnl.amount)), accountId: acc.accountId, categoryId: pnl.categoryId ?? "" };
  }
  // 轉帳：[轉出本金, 轉入, 手續費(轉出帳戶), 手續費支出]
  const out = accountEntries.find((e) => dec(e.amount).isNegative());
  const inn = accountEntries.find((e) => dec(e.amount).isPositive());
  if (!out?.accountId || !inn?.accountId) return null;
  const fee = t.entries.filter((e) => e.role === "expense").reduce((s, e) => s.plus(dec(e.amount)), ZERO);
  const outTotal = accountEntries
    .filter((e) => e.accountId === out.accountId && dec(e.amount).isNegative())
    .reduce((s, e) => s.plus(dec(e.amount).abs()), ZERO);
  const principal = outTotal.minus(fee);
  return {
    ...base,
    amount: toStr(principal),
    accountId: out.accountId,
    toAccountId: inn.accountId,
    amountIn: out.currency !== inn.currency ? toStr(dec(inn.amount)) : "",
    fee: fee.isZero() ? "" : toStr(fee),
  };
}
