import { describe, expect, it } from "vitest";
import type { Account, Transaction, TransactionEntry, TransactionKind } from "@/lib/domain/types";
import { buildExpenseEntries, buildRefundEntries, buildTransferEntries, validateEntries } from "@/lib/finance/ledger";
import {
  clampedDate,
  dueDateFor,
  lastStatementDate,
  nextStatementDate,
  summarizeCard,
} from "@/lib/finance/credit-card";

const now = "2026-12-12T08:00:00+08:00";
const base = { createdAt: now, updatedAt: now, revision: 1, syncedRevision: null, deletedAt: null };

function card(opts: Partial<Account> = {}): Account {
  return {
    ...base, id: "card", name: "卡", type: "credit_card", currency: "TWD", openingBalance: "0", openingDate: "2026-01-01",
    icon: "", color: "", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
    creditCard: { issuer: "台新", creditLimit: "50000", statementDay: 5, dueDay: 20 },
    ...opts,
  };
}

let n = 0;
function tx(kind: TransactionKind, entries: TransactionEntry[], date: string): Transaction {
  validateEntries(kind, entries);
  return {
    ...base, id: `t${++n}`, kind, title: kind, occurredAt: now, occurredDate: date, entries,
    fxRate: null, note: "", tagIds: [], investmentTradeId: null, recurringRuleId: null,
    installmentPlanId: null, refundOfId: null, externalId: null, source: "app",
  };
}
const spend = (amount: string, date: string) =>
  tx("expense", buildExpenseEntries({ accountId: "card", categoryId: "food", amount, currency: "TWD" }), date);
const pay = (amount: string, date: string) =>
  tx("card_payment", buildTransferEntries({ fromAccountId: "bank", toAccountId: "card", amountOut: amount, currencyOut: "TWD" }), date);
const refund = (amount: string, date: string) =>
  tx("refund", buildRefundEntries({ accountId: "card", categoryId: "food", amount, currency: "TWD" }), date);

describe("帳單日期", () => {
  it("結帳日超過月底時取月底（含閏年）", () => {
    expect(clampedDate(2026, 2, 31)).toBe("2026-02-28");
    expect(clampedDate(2028, 2, 31)).toBe("2028-02-29");
    expect(clampedDate(2026, 13, 5)).toBe("2027-01-05");
    expect(clampedDate(2026, 0, 31)).toBe("2025-12-31");
  });

  it("最近一次與下一次結帳日", () => {
    expect(lastStatementDate("2026-12-12", 5)).toBe("2026-12-05");
    expect(lastStatementDate("2026-12-05", 5)).toBe("2026-12-05"); // 結帳日當天算本期
    expect(lastStatementDate("2026-12-04", 5)).toBe("2026-11-05");
    expect(nextStatementDate("2026-12-05", 5)).toBe("2027-01-05");
    expect(lastStatementDate("2026-03-15", 31)).toBe("2026-02-28");
    expect(nextStatementDate("2026-02-15", 31)).toBe("2026-02-28");
  });

  it("繳款截止日在結帳日之後", () => {
    expect(dueDateFor("2026-12-05", 20)).toBe("2026-12-20"); // 同月
    expect(dueDateFor("2026-12-25", 10)).toBe("2027-01-10"); // 次月
    expect(dueDateFor("2026-01-31", 31)).toBe("2026-02-28"); // 月底校正
  });
});

describe("信用卡摘要", () => {
  it("已出帳、未出帳、繳款、可用額度", () => {
    const txs = [
      spend("3000", "2026-11-20"), // 上期（11/6–12/5）
      spend("2000", "2026-12-05"), // 結帳日當天 → 上期
      spend("800", "2026-12-08"), // 本期未出帳
      refund("300", "2026-12-09"), // 本期退款
      pay("1000", "2026-12-10"), // 部分繳款
    ];
    const s = summarizeCard(card(), txs, "2026-12-12");
    expect(s.lastStatement).toBe("2026-12-05");
    expect(s.nextStatement).toBe("2027-01-05");
    expect(s.dueDate).toBe("2026-12-20");
    expect(s.statementBalance.toFixed()).toBe("5000");
    expect(s.paidSinceStatement.toFixed()).toBe("1000");
    expect(s.unpaid.toFixed()).toBe("4000");
    expect(s.cycleSpending.toFixed()).toBe("800");
    expect(s.unbilled.toFixed()).toBe("500");
    expect(s.owed.toFixed()).toBe("4500"); // 5000 + 800 − 300 − 1000
    expect(s.available!.toFixed()).toBe("45500");
    expect(s.overdue).toBe(false);
  });

  it("繳清後未繳款為 0；超繳不會變負數", () => {
    const s = summarizeCard(card(), [spend("1000", "2026-12-01"), pay("1200", "2026-12-10")], "2026-12-12");
    expect(s.unpaid.toFixed()).toBe("0");
    expect(s.owed.toFixed()).toBe("-200"); // 溢繳：卡片有餘額
  });

  it("超過繳款截止日仍未繳清 → 逾期", () => {
    const s = summarizeCard(card(), [spend("1000", "2026-12-01")], "2026-12-21");
    expect(s.unpaid.toFixed()).toBe("1000");
    expect(s.overdue).toBe(true);
  });

  it("期初欠款計入帳單；已刪除交易不計；未設定額度時可用額度為 null", () => {
    const deleted = { ...spend("999", "2026-12-01"), deletedAt: now };
    const s = summarizeCard(card({ openingBalance: "1500", creditCard: undefined }), [deleted], "2026-12-12");
    expect(s.statementBalance.toFixed()).toBe("1500"); // 未設定結帳日 → 月底結帳，11/30
    expect(s.lastStatement).toBe("2026-11-30");
    expect(s.dueDate).toBe("2026-12-15");
    expect(s.available).toBeNull();
  });
});

import { buildReminders } from "@/lib/finance/reminders";
import type { InstallmentPlan, RecurringRule } from "@/lib/domain/types";

describe("首頁提醒", () => {
  const rule = {
    ...base, id: "r", title: "房租", kind: "expense", amount: "12000", accountId: "card", toAccountId: null, categoryId: "c",
    startDate: "2026-01-15", endDate: null, frequency: "monthly", interval: 1, autoCreate: true, isPaused: false,
    lastHandledDate: "2026-11-15", note: "", tagIds: [], assetId: null,
  } satisfies RecurringRule;
  const plan = {
    ...base, id: "p", title: "手機", totalAmount: "3000", periods: 3, fee: "0", firstDate: "2026-11-18", accountId: "card",
    categoryId: "c", generatedPeriods: 1, status: "active", note: "",
  } satisfies InstallmentPlan;

  it("7 天內：信用卡繳款、重複交易、分期；逾期排最前", () => {
    const r = buildReminders({ accounts: [card()], transactions: [spend("1000", "2026-12-01")], rules: [rule], plans: [plan] }, "2026-12-12");
    expect(r.map((x) => [x.kind, x.date])).toEqual([
      ["recurring", "2026-12-15"],
      ["installment", "2026-12-18"],
    ]); // 卡片 12/20 才截止，超過 7 天不列
    const soon = buildReminders({ accounts: [card()], transactions: [spend("1000", "2026-12-01")], rules: [], plans: [] }, "2026-12-14");
    expect(soon.map((x) => [x.kind, x.date, x.amount.toString()])).toEqual([["card", "2026-12-20", "1000"]]);
    const overdue = buildReminders({ accounts: [card()], transactions: [spend("1000", "2026-12-01")], rules: [], plans: [] }, "2026-12-21");
    expect(overdue[0]).toMatchObject({ kind: "card", overdue: true });
  });

  it("暫停的規則、已取消的分期、已繳清的卡不提醒", () => {
    const r = buildReminders(
      { accounts: [card()], transactions: [spend("1000", "2026-12-01"), pay("1000", "2026-12-08")], rules: [{ ...rule, isPaused: true }], plans: [{ ...plan, status: "cancelled" }] },
      "2026-12-12",
    );
    expect(r).toEqual([]);
  });
});
