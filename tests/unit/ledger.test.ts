import { describe, expect, it } from "vitest";
import type { Account, Transaction, TransactionEntry, TransactionKind } from "@/lib/domain/types";
import {
  buildAdjustmentEntries,
  buildExpenseEntries,
  buildIncomeEntries,
  buildRefundEntries,
  buildTransferEntries,
  computeAccountBalances,
  computeNetWorth,
  summarizePeriod,
  validateEntries,
} from "@/lib/finance/ledger";

const now = "2026-12-12T08:00:00+08:00";
const base = { createdAt: now, updatedAt: now, revision: 1, syncedRevision: null, deletedAt: null };

function account(id: string, type: Account["type"], opening = "0", currency = "TWD"): Account {
  return {
    ...base, id, name: id, type, currency, openingBalance: opening, openingDate: "2026-01-01",
    icon: "", color: "", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true,
    isArchived: false, hiddenOnDashboard: false,
  };
}

let n = 0;
function tx(kind: TransactionKind, entries: TransactionEntry[], date = "2026-12-01"): Transaction {
  validateEntries(kind, entries);
  return {
    ...base, id: `t${++n}`, kind, title: kind, occurredAt: now, occurredDate: date, entries,
    fxRate: null, note: "", tagIds: [], investmentTradeId: null, recurringRuleId: null,
    installmentPlanId: null, refundOfId: null, externalId: null, source: "app",
  };
}

const bankA = account("bankA", "bank", "50000");
const bankB = account("bankB", "bank", "0");
const card = account("card", "credit_card", "0");
const accounts = [bankA, bankB, card];

describe("一般記帳", () => {
  it("午餐 120 元：支出 120、淨資產減少 120", () => {
    const txs = [tx("expense", buildExpenseEntries({ accountId: "bankA", categoryId: "food", amount: "120", currency: "TWD" }))];
    const bal = computeAccountBalances(accounts, txs);
    expect(bal.get("bankA")!.toFixed()).toBe("49880");
    expect(summarizePeriod(txs, "2026-12-01", "2026-12-31").expense.toFixed()).toBe("120");
    expect(computeNetWorth(accounts, bal, {}).netWorth.toFixed()).toBe("49880");
  });

  it("薪資 45,000：收入增加、淨資產增加", () => {
    const txs = [tx("income", buildIncomeEntries({ accountId: "bankA", categoryId: "salary", amount: "45000", currency: "TWD" }))];
    const bal = computeAccountBalances(accounts, txs);
    expect(bal.get("bankA")!.toFixed()).toBe("95000");
    expect(summarizePeriod(txs, "2026-12-01", "2026-12-31").income.toFixed()).toBe("45000");
  });

  it("轉帳 10,000 + 手續費 15：本金不計收支，淨資產只減 15", () => {
    const txs = [tx("transfer", buildTransferEntries({ fromAccountId: "bankA", toAccountId: "bankB", amountOut: "10000", currencyOut: "TWD", fee: "15", feeCategoryId: "fee" }))];
    const bal = computeAccountBalances(accounts, txs);
    expect(bal.get("bankA")!.toFixed()).toBe("39985");
    expect(bal.get("bankB")!.toFixed()).toBe("10000");
    const s = summarizePeriod(txs, "2026-12-01", "2026-12-31");
    expect(s.income.toFixed()).toBe("0");
    expect(s.expense.toFixed()).toBe("15");
    expect(computeNetWorth(accounts, bal, {}).netWorth.toFixed()).toBe("49985");
  });

  it("刪除交易後餘額恢復", () => {
    const t = tx("expense", buildExpenseEntries({ accountId: "bankA", categoryId: "food", amount: "500", currency: "TWD" }));
    const deleted = { ...t, deletedAt: now };
    expect(computeAccountBalances(accounts, [deleted]).get("bankA")!.toFixed()).toBe("50000");
  });

  it("同幣別轉帳金額不一致會被拒絕", () => {
    expect(() => buildTransferEntries({ fromAccountId: "bankA", toAccountId: "bankB", amountOut: "100", amountIn: "90", currencyOut: "TWD" })).toThrow();
  });

  it("金額不可為 0 或負數", () => {
    expect(() => buildExpenseEntries({ accountId: "bankA", categoryId: "food", amount: "0", currency: "TWD" })).toThrow();
    expect(() => buildExpenseEntries({ accountId: "bankA", categoryId: "food", amount: "-5", currency: "TWD" })).toThrow();
  });

  it("小數金額不產生浮點誤差", () => {
    const txs = [
      tx("expense", buildExpenseEntries({ accountId: "bankB", categoryId: "x", amount: "0.1", currency: "TWD" })),
      tx("expense", buildExpenseEntries({ accountId: "bankB", categoryId: "x", amount: "0.2", currency: "TWD" })),
    ];
    expect(computeAccountBalances(accounts, txs).get("bankB")!.toFixed()).toBe("-0.3");
  });

  it("餘額調整留下紀錄但不計收支", () => {
    const txs = [tx("balance_adjustment", buildAdjustmentEntries({ accountId: "bankA", amount: "-300", currency: "TWD" }))];
    expect(computeAccountBalances(accounts, txs).get("bankA")!.toFixed()).toBe("49700");
    const s = summarizePeriod(txs, "2026-12-01", "2026-12-31");
    expect(s.income.isZero() && s.expense.isZero()).toBe(true);
  });
});

describe("信用卡", () => {
  const spend = () => tx("expense", buildExpenseEntries({ accountId: "card", categoryId: "shop", amount: "3000", currency: "TWD" }));

  it("消費增加負債、計入支出，負債不算正資產", () => {
    const txs = [spend()];
    const bal = computeAccountBalances(accounts, txs);
    const nw = computeNetWorth(accounts, bal, {});
    expect(nw.totalLiabilities.toFixed()).toBe("3000");
    expect(nw.totalAssets.toFixed()).toBe("50000");
    expect(nw.netWorth.toFixed()).toBe("47000");
    expect(summarizePeriod(txs, "2026-12-01", "2026-12-31").expense.toFixed()).toBe("3000");
  });

  it("繳款減少負債且不重複計入支出", () => {
    const txs = [spend(), tx("card_payment", buildTransferEntries({ fromAccountId: "bankA", toAccountId: "card", amountOut: "3000", currencyOut: "TWD" }))];
    const bal = computeAccountBalances(accounts, txs);
    const nw = computeNetWorth(accounts, bal, {});
    expect(nw.totalLiabilities.toFixed()).toBe("0");
    expect(nw.netWorth.toFixed()).toBe("47000");
    expect(summarizePeriod(txs, "2026-12-01", "2026-12-31").expense.toFixed()).toBe("3000");
  });

  it("部分繳款", () => {
    const txs = [spend(), tx("card_payment", buildTransferEntries({ fromAccountId: "bankA", toAccountId: "card", amountOut: "1000", currencyOut: "TWD" }))];
    const nw = computeNetWorth(accounts, computeAccountBalances(accounts, txs), {});
    expect(nw.totalLiabilities.toFixed()).toBe("2000");
  });

  it("退款沖銷支出與負債，不算收入", () => {
    const txs = [spend(), tx("refund", buildRefundEntries({ accountId: "card", categoryId: "shop", amount: "1000", currency: "TWD" }))];
    const s = summarizePeriod(txs, "2026-12-01", "2026-12-31");
    expect(s.expense.toFixed()).toBe("2000");
    expect(s.income.toFixed()).toBe("0");
    const nw = computeNetWorth(accounts, computeAccountBalances(accounts, txs), {});
    expect(nw.totalLiabilities.toFixed()).toBe("2000");
  });
});

describe("外幣", () => {
  it("換匯本金不計收支，淨資產以主幣計算", () => {
    const usd = account("usd", "foreign_currency", "0", "USD");
    const accs = [bankA, usd];
    const t = tx("transfer", buildTransferEntries({ fromAccountId: "bankA", toAccountId: "usd", amountOut: "10000", currencyOut: "TWD", amountIn: "312.5", currencyIn: "USD" }));
    const bal = computeAccountBalances(accs, [t]);
    expect(bal.get("usd")!.toFixed()).toBe("312.5");
    expect(summarizePeriod([t], "2026-12-01", "2026-12-31").expense.toFixed()).toBe("0");
    const nw = computeNetWorth(accs, bal, { USD: "32.5" });
    expect(nw.netWorth.toFixed()).toBe("50156.25");
    expect(computeNetWorth(accs, bal, {}).missingRates).toEqual(["USD"]);
  });
});
