import { describe, expect, it } from "vitest";
import type { Account, Category, Tag, Transaction } from "@/lib/domain/types";
import { buildExpenseEntries, buildIncomeEntries, buildTransferEntries, recategorizeEntries } from "@/lib/finance/ledger";
import { transactionToForm } from "@/lib/finance/form";
import {
  EMPTY_CRITERIA,
  categoryUsage,
  filterTransactions,
  sortTransactions,
  tagUsage,
  type Lookups,
} from "@/lib/finance/query";

const rec = { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", revision: 1, syncedRevision: null, deletedAt: null };
const category = (id: string, name: string, kind: "income" | "expense", parentId: string | null = null): Category => ({
  ...rec, id, name, kind, parentId, icon: "", color: "", sortOrder: 0, isHidden: false, isArchived: false, systemKey: null,
});
const account = (id: string, name: string, currency = "TWD"): Account => ({
  ...rec, id, name, type: "bank", currency, openingBalance: "0", openingDate: "2026-01-01", icon: "", color: "", note: "",
  sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
});
const tag = (id: string, name: string): Tag => ({ ...rec, id, name, color: "", isArchived: false });

let seq = 0;
function tx(p: Partial<Transaction> & Pick<Transaction, "kind" | "entries">): Transaction {
  seq++;
  return {
    ...rec, id: `t${seq}`, title: "", occurredAt: `2026-12-${String(seq).padStart(2, "0")}T10:00:00+08:00`,
    occurredDate: `2026-12-${String(seq).padStart(2, "0")}`, fxRate: null, note: "", tagIds: [], investmentTradeId: null,
    recurringRuleId: null, installmentPlanId: null, refundOfId: null, externalId: null, source: "app",
    createdAt: `2026-12-01T00:00:${String(seq).padStart(2, "0")}Z`, ...p,
  };
}

const food = category("food", "餐飲", "expense");
const lunch = category("lunch", "午餐", "expense", "food");
const traffic = category("traffic", "交通", "expense");
const salary = category("salary", "薪資", "income");
const bank = account("bank", "台新");
const cash = account("cash", "錢包");
const usd = account("usd", "美元", "USD");
const travel = tag("travel", "旅遊");
const lk: Lookups = {
  categories: new Map([food, lunch, traffic, salary].map((c) => [c.id, c])),
  accounts: new Map([bank, cash, usd].map((a) => [a.id, a])),
  tags: new Map([[travel.id, travel]]),
};

const tLunch = tx({ kind: "expense", title: "便當", entries: buildExpenseEntries({ accountId: "cash", categoryId: "lunch", amount: "120", currency: "TWD" }) });
const tBus = tx({ kind: "expense", note: "去機場", tagIds: ["travel"], entries: buildExpenseEntries({ accountId: "bank", categoryId: "traffic", amount: "800", currency: "TWD" }) });
const tSalary = tx({ kind: "income", entries: buildIncomeEntries({ accountId: "bank", categoryId: "salary", amount: "50000", currency: "TWD" }) });
const tTransfer = tx({ kind: "transfer", entries: buildTransferEntries({ fromAccountId: "bank", toAccountId: "cash", amountOut: "3000", currencyOut: "TWD", fee: "15", feeCategoryId: "traffic" }) });
const tFx = tx({ kind: "transfer", entries: buildTransferEntries({ fromAccountId: "bank", toAccountId: "usd", amountOut: "3200", currencyOut: "TWD", amountIn: "100", currencyIn: "USD" }) });
const all = [tLunch, tBus, tSalary, tTransfer, tFx];

const f = (p: Partial<typeof EMPTY_CRITERIA>) => filterTransactions(all, { ...EMPTY_CRITERIA, ...p }, lk).map((t) => t.id);

describe("交易篩選", () => {
  it("種類", () => {
    expect(f({ kind: "income" })).toEqual([tSalary.id]);
    expect(f({ kind: "expense" })).toEqual([tLunch.id, tBus.id]);
    expect(f({ kind: "transfer" })).toEqual([tTransfer.id, tFx.id]);
  });
  it("搜尋名稱、備註、分類（含父分類）、帳戶、標籤，多關鍵字需全部符合", () => {
    expect(f({ query: "便當" })).toEqual([tLunch.id]);
    expect(f({ query: "機場" })).toEqual([tBus.id]);
    expect(f({ query: "餐飲" })).toEqual([tLunch.id]);
    expect(f({ query: "旅遊" })).toEqual([tBus.id]);
    expect(f({ query: "錢包" })).toEqual([tLunch.id, tTransfer.id]);
    expect(f({ query: "台新 交通" })).toEqual([tBus.id, tTransfer.id]);
  });
  it("父分類包含子分類", () => {
    expect(f({ categoryIds: ["food"] })).toEqual([tLunch.id]);
    expect(f({ categoryIds: ["lunch"] })).toEqual([tLunch.id]);
  });
  it("帳戶、標籤、幣別、金額區間（含端點）", () => {
    expect(f({ accountIds: ["usd"] })).toEqual([tFx.id]);
    expect(f({ tagIds: ["travel"] })).toEqual([tBus.id]);
    expect(f({ currencies: ["USD"] })).toEqual([tFx.id]);
    expect(f({ minAmount: "120", maxAmount: "800" })).toEqual([tLunch.id, tBus.id]);
    expect(f({ minAmount: "3000" })).toEqual([tSalary.id, tTransfer.id, tFx.id]);
  });
  it("已刪除的交易不出現", () => {
    expect(filterTransactions([{ ...tLunch, deletedAt: "x" }], EMPTY_CRITERIA, lk)).toEqual([]);
  });
});

describe("排序", () => {
  it("日期、金額、建立時間", () => {
    expect(sortTransactions(all, "date_desc")[0].id).toBe(tFx.id);
    expect(sortTransactions(all, "date_asc")[0].id).toBe(tLunch.id);
    expect(sortTransactions(all, "amount_desc").map((t) => t.id)).toEqual([tSalary.id, tFx.id, tTransfer.id, tBus.id, tLunch.id]);
    expect(sortTransactions(all, "amount_asc")[0].id).toBe(tLunch.id);
    expect(sortTransactions(all, "created_desc")[0].id).toBe(tFx.id);
  });
});

describe("使用統計", () => {
  it("分類與標籤", () => {
    const cu = categoryUsage(all);
    expect(cu.get("traffic")).toBe(2); // 交通＋轉帳手續費
    expect(cu.get("salary")).toBe(1);
    expect(tagUsage(all).get("travel")).toBe(1);
  });
});

describe("改分類", () => {
  it("只換分類，金額不變；種類不符或轉帳時拒絕", () => {
    const entries = recategorizeEntries(tLunch, "traffic", "expense");
    expect(entries.find((e) => e.role === "expense")!.categoryId).toBe("traffic");
    expect(entries.map((e) => e.amount)).toEqual(tLunch.entries.map((e) => e.amount));
    expect(() => recategorizeEntries(tLunch, "salary", "income")).toThrow();
    expect(() => recategorizeEntries(tTransfer, "traffic", "expense")).toThrow();
  });
});

describe("交易還原為表單", () => {
  it("支出", () => {
    const v = transactionToForm(tLunch)!;
    expect(v).toMatchObject({ mode: "expense", amount: "120", accountId: "cash", categoryId: "lunch", date: tLunch.occurredDate, time: "10:00" });
  });
  it("轉帳含手續費：本金與手續費分開", () => {
    const v = transactionToForm(tTransfer)!;
    expect(v).toMatchObject({ mode: "transfer", amount: "3000", fee: "15", accountId: "bank", toAccountId: "cash", amountIn: "" });
  });
  it("跨幣別轉帳帶出轉入金額", () => {
    expect(transactionToForm(tFx)).toMatchObject({ amount: "3200", amountIn: "100", toAccountId: "usd" });
  });
  it("投資相關交易不可用一般表單編輯", () => {
    expect(transactionToForm({ ...tLunch, investmentTradeId: "x" })).toBeNull();
  });
});
