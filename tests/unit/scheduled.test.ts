import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, createRefund, createTransaction, deleteTransactions, ensureSeeded } from "@/lib/db/repository";
import {
  cancelInstallment,
  confirmOccurrence,
  createInstallmentPlan,
  createRecurringRule,
  generateDueTransactions,
  payOffInstallment,
  pendingOccurrences,
  skipOccurrence,
  type RecurringRuleInput,
} from "@/lib/db/scheduled";
import { buildExpenseEntries, computeAccountBalances, summarizePeriod } from "@/lib/finance/ledger";

let db: FinanceDB;
let i = 0;
beforeEach(async () => {
  db = new FinanceDB(`sched-${++i}`);
  await ensureSeeded(db);
});

const base = {
  currency: "TWD", openingDate: "2026-01-01", icon: "", color: "", note: "", sortOrder: 0, includeInNetWorth: true,
  isActive: true, isArchived: false, hiddenOnDashboard: false,
};
const bank = () => createAccount(db, { ...base, name: "銀行", type: "bank", openingBalance: "100000" });
const card = () => createAccount(db, { ...base, name: "卡", type: "credit_card", openingBalance: "0" });
const cat = async (name: string) => (await db.categories.filter((c) => c.name === name).first())!.id;
const live = async () => (await db.transactions.toArray()).filter((t) => !t.deletedAt);
const balance = async (id: string) => computeAccountBalances(await db.accounts.toArray(), await db.transactions.toArray()).get(id)!.toFixed();

async function rent(accountId: string, p: Partial<RecurringRuleInput> = {}) {
  return createRecurringRule(db, {
    title: "房租", kind: "expense", amount: "12000", accountId, toAccountId: null, categoryId: await cat("住房"),
    startDate: "2026-09-05", endDate: null, frequency: "monthly", interval: 1, autoCreate: true, isPaused: false,
    note: "", tagIds: [], assetId: null, ...p,
  });
}

describe("重複交易自動產生", () => {
  it("補齊到今天、重複執行不重複記帳、刪除的不會補回", async () => {
    const b = await bank();
    const rule = await rent(b.id);
    const r1 = await generateDueTransactions(db, "2026-12-12");
    expect(r1).toEqual({ created: 4, errors: [] });
    expect((await live()).map((t) => t.occurredDate).sort()).toEqual(["2026-09-05", "2026-10-05", "2026-11-05", "2026-12-05"]);
    expect((await db.recurringRules.get(rule.id))!.lastHandledDate).toBe("2026-12-05");
    expect(await balance(b.id)).toBe("52000");

    expect((await generateDueTransactions(db, "2026-12-12")).created).toBe(0);
    const t = (await live())[0];
    await deleteTransactions(db, [t.id]);
    expect((await generateDueTransactions(db, "2026-12-12")).created).toBe(0);
    expect(await live()).toHaveLength(3);

    expect((await generateDueTransactions(db, "2027-01-05")).created).toBe(1);
  });

  it("兩台裝置產生同一期 → 相同的交易 ID", async () => {
    const b = await bank();
    const rule = await rent(b.id);
    await generateDueTransactions(db, "2026-09-05");
    const id1 = (await live())[0].id;
    const other = new FinanceDB(`sched-other-${i}`);
    await ensureSeeded(other);
    await other.accounts.put(b);
    await other.categories.bulkPut(await db.categories.toArray());
    await other.recurringRules.put({ ...rule });
    await generateDueTransactions(other, "2026-09-05");
    expect((await other.transactions.toArray())[0].id).toBe(id1);
    other.close();
  });

  it("暫停時不產生；需要確認的規則依序確認或略過，可改金額", async () => {
    const b = await bank();
    const paused = await rent(b.id, { isPaused: true });
    const manual = await rent(b.id, { title: "電費", amount: "800", autoCreate: false, startDate: "2026-11-20" });
    expect((await generateDueTransactions(db, "2026-12-12")).created).toBe(0);

    const pending = pendingOccurrences([paused, manual], "2026-12-12");
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ date: "2026-11-20", count: 1 });
    expect(pendingOccurrences([manual], "2026-12-25")[0].count).toBe(2);

    await expect(confirmOccurrence(db, manual.id, "2026-12-20", undefined, "2026-12-25")).rejects.toThrow("依日期順序");
    await confirmOccurrence(db, manual.id, "2026-11-20", "950", "2026-12-25");
    expect((await live())[0].entries.find((e) => e.role === "expense")!.amount).toBe("950");
    await skipOccurrence(db, manual.id, "2026-12-20", "2026-12-25");
    expect(pendingOccurrences([(await db.recurringRules.get(manual.id))!], "2026-12-25")).toEqual([]);
    expect(await live()).toHaveLength(1);
  });

  it("每月轉帳到信用卡 → 記為繳卡費（不計收支）", async () => {
    const b = await bank();
    const c = await card();
    await createRecurringRule(db, {
      title: "繳卡費", kind: "transfer", amount: "3000", accountId: b.id, toAccountId: c.id, categoryId: null,
      startDate: "2026-12-01", endDate: null, frequency: "monthly", interval: 1, autoCreate: true, isPaused: false, note: "", tagIds: [], assetId: null,
    });
    await generateDueTransactions(db, "2026-12-12");
    const [t] = await live();
    expect(t.kind).toBe("card_payment");
    const s = summarizePeriod(await live(), "2026-12-01", "2026-12-31");
    expect(s.expense.toFixed()).toBe("0");
  });
});

describe("分期付款", () => {
  it("每期出帳記一筆支出（含手續費），總額不預先計入；全部付完自動完成", async () => {
    const c = await card();
    const plan = await createInstallmentPlan(db, {
      title: "手機", totalAmount: "30000", periods: 3, fee: "300", firstDate: "2026-10-15",
      accountId: c.id, categoryId: await cat("購物"), note: "",
    });
    expect(await live()).toHaveLength(0);
    await generateDueTransactions(db, "2026-11-20");
    expect(await live()).toHaveLength(2);
    const nov = summarizePeriod(await live(), "2026-11-01", "2026-11-30");
    expect(nov.expense.toFixed()).toBe("10100");
    expect(await balance(c.id)).toBe("-20200");
    expect((await db.installmentPlans.get(plan.id))!.generatedPeriods).toBe(2);

    await generateDueTransactions(db, "2026-12-31");
    expect((await db.installmentPlans.get(plan.id))!.status).toBe("completed");
    expect(await balance(c.id)).toBe("-30300");
  });

  it("提前清償：剩餘本金一次記一筆並完成；取消：停止產生", async () => {
    const c = await card();
    const shop = await cat("購物");
    const p1 = await createInstallmentPlan(db, { title: "筆電", totalAmount: "12000", periods: 12, fee: "0", firstDate: "2026-11-01", accountId: c.id, categoryId: shop, note: "" });
    await generateDueTransactions(db, "2026-12-12");
    await payOffInstallment(db, p1.id, { fee: "0", date: "2026-12-12" });
    expect((await db.installmentPlans.get(p1.id))!.status).toBe("completed");
    expect(await balance(c.id)).toBe("-12000");
    expect((await generateDueTransactions(db, "2027-06-01")).created).toBe(0);

    const p2 = await createInstallmentPlan(db, { title: "沙發", totalAmount: "6000", periods: 6, fee: "0", firstDate: "2026-12-01", accountId: c.id, categoryId: shop, note: "" });
    await generateDueTransactions(db, "2026-12-12");
    await cancelInstallment(db, p2.id);
    expect((await generateDueTransactions(db, "2027-06-01")).created).toBe(0);
    expect(await balance(c.id)).toBe("-13000");
  });
});

describe("退款", () => {
  it("部分退款沖銷支出；累計不可超過原金額", async () => {
    const c = await card();
    const food = await cat("餐飲");
    const t = await createTransaction(db, {
      kind: "expense", title: "晚餐", occurredAt: "2026-12-10T19:00:00+08:00", occurredDate: "2026-12-10",
      entries: buildExpenseEntries({ accountId: c.id, categoryId: food, amount: "1000", currency: "TWD" }),
    });
    await createRefund(db, t.id, { amount: "300", date: "2026-12-11", time: "10:00" });
    await expect(createRefund(db, t.id, { amount: "800", date: "2026-12-11", time: "10:00" })).rejects.toThrow("最多可退款 700");
    const s = summarizePeriod(await live(), "2026-12-01", "2026-12-31");
    expect(s.expense.toFixed()).toBe("700");
    expect(s.income.toFixed()).toBe("0");
    expect(await balance(c.id)).toBe("-700");
  });
});
