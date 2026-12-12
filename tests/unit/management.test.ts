import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import {
  batchSetCategory,
  createAccount,
  createCategory,
  createTag,
  createTransaction,
  deleteAccount,
  deleteCategory,
  deleteTag,
  deleteTransactions,
  duplicateTransaction,
  ensureSeeded,
  reassignCategory,
  reorderCategories,
  updateCategory,
  updateTag,
  updateTransaction,
} from "@/lib/db/repository";
import type { Category } from "@/lib/domain/types";
import { buildExpenseEntries, buildIncomeEntries, buildTransferEntries, computeAccountBalances } from "@/lib/finance/ledger";

let db: FinanceDB;
let n = 0;
beforeEach(async () => {
  db = new FinanceDB(`mgmt-${++n}`);
  await ensureSeeded(db);
});

const baseAcc = {
  type: "cash" as const, currency: "TWD", openingBalance: "1000", openingDate: "2026-01-01", icon: "wallet",
  color: "#000", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
};
const cat = async (kind: "income" | "expense", name?: string) =>
  (await db.categories.filter((c) => c.kind === kind && (!name || c.name === name)).first())!;

async function expense(accountId: string, categoryId: string, amount: string, extra: Record<string, unknown> = {}) {
  return createTransaction(db, {
    kind: "expense", title: "測試", occurredAt: "2026-12-12T12:00:00+08:00", occurredDate: "2026-12-12",
    entries: buildExpenseEntries({ accountId, categoryId, amount, currency: "TWD" }), ...extra,
  });
}
const balance = async (id: string) =>
  computeAccountBalances(await db.accounts.toArray(), await db.transactions.toArray()).get(id)!.toFixed();

describe("交易編輯、複製、批次", () => {
  it("修改金額與帳戶後兩個帳戶餘額都重算", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const b = await createAccount(db, { ...baseAcc, name: "B" });
    const food = await cat("expense", "餐飲");
    const t = await expense(a.id, food.id, "100");
    expect(await balance(a.id)).toBe("900");
    await updateTransaction(db, t.id, {
      entries: buildExpenseEntries({ accountId: b.id, categoryId: food.id, amount: "250", currency: "TWD" }),
      tagIds: ["x"],
    });
    expect(await balance(a.id)).toBe("1000");
    expect(await balance(b.id)).toBe("750");
    expect((await db.transactions.get(t.id))!.tagIds).toEqual(["x"]);
  });

  it("複製交易產生新 id、新日期，不帶 externalId", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const t = await expense(a.id, (await cat("expense")).id, "60", { externalId: "ext-1", tagIds: ["t1"] });
    const c = await duplicateTransaction(db, t.id, { date: "2026-12-13", time: "08:30" });
    expect(c.id).not.toBe(t.id);
    expect(c.externalId).toBeNull();
    expect(c.occurredDate).toBe("2026-12-13");
    expect(c.occurredAt).toBe("2026-12-13T08:30:00+08:00");
    expect(c.tagIds).toEqual(["t1"]);
    expect(await balance(a.id)).toBe("880");
  });

  it("批次改分類只改相符的收支交易，轉帳略過", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const b = await createAccount(db, { ...baseAcc, name: "B" });
    const food = await cat("expense", "餐飲");
    const traffic = await cat("expense", "交通");
    const salary = await cat("income", "薪資");
    const e1 = await expense(a.id, food.id, "10");
    const i1 = await createTransaction(db, {
      kind: "income", title: "", occurredAt: "2026-12-12T09:00:00+08:00", occurredDate: "2026-12-12",
      entries: buildIncomeEntries({ accountId: a.id, categoryId: salary.id, amount: "500", currency: "TWD" }),
    });
    const tr = await createTransaction(db, {
      kind: "transfer", title: "", occurredAt: "2026-12-12T09:00:00+08:00", occurredDate: "2026-12-12",
      entries: buildTransferEntries({ fromAccountId: a.id, toAccountId: b.id, amountOut: "100", currencyOut: "TWD", fee: "15", feeCategoryId: (await db.categories.filter((c) => c.systemKey === "fee").first())!.id }),
    });
    const r = await batchSetCategory(db, [e1.id, i1.id, tr.id], traffic.id);
    expect(r).toEqual({ updated: 1, skipped: 2 });
    expect((await db.transactions.get(e1.id))!.entries.find((e) => e.role === "expense")!.categoryId).toBe(traffic.id);
    expect(await balance(a.id)).toBe(String(1000 - 10 + 500 - 115));
  });

  it("批次刪除全部軟刪除並更新餘額", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const c = await cat("expense");
    const t1 = await expense(a.id, c.id, "10");
    const t2 = await expense(a.id, c.id, "20");
    await deleteTransactions(db, [t1.id, t2.id]);
    expect(await balance(a.id)).toBe("1000");
    expect((await db.transactions.toArray()).every((t) => t.deletedAt)).toBe(true);
  });
});

describe("分類管理", () => {
  it("建立子分類，最多兩層，種類需相同", async () => {
    const food = await cat("expense", "餐飲");
    const lunch = await createCategory(db, { kind: "expense", name: " 午餐 ", parentId: food.id, icon: "utensils", color: "#f00" });
    expect(lunch.name).toBe("午餐");
    expect(lunch.parentId).toBe(food.id);
    await expect(createCategory(db, { kind: "expense", name: "x", parentId: lunch.id, icon: "", color: "" })).rejects.toThrow("子分類下");
    await expect(createCategory(db, { kind: "income", name: "x", parentId: food.id, icon: "", color: "" })).rejects.toThrow("種類");
    // 已有子分類的分類不能變成子分類
    const traffic = await cat("expense", "交通");
    await expect(updateCategory(db, food.id, { parentId: traffic.id })).rejects.toThrow("子分類");
  });

  it("系統分類不能封存或刪除", async () => {
    const fee = (await db.categories.filter((c) => c.systemKey === "fee").first())!;
    await expect(updateCategory(db, fee.id, { isArchived: true })).rejects.toThrow();
    await expect(deleteCategory(db, fee.id)).rejects.toThrow();
    await updateCategory(db, fee.id, { name: "銀行手續費" });
    expect((await db.categories.get(fee.id))!.name).toBe("銀行手續費");
  });

  it("已使用的分類不能刪除；重新指定後交易移到新分類並封存舊分類", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const food = await cat("expense", "餐飲");
    const drinks = await createCategory(db, { kind: "expense", name: "飲料", parentId: null, icon: "", color: "" });
    const t = await expense(a.id, drinks.id, "50");
    await expect(deleteCategory(db, drinks.id)).rejects.toThrow("重新指定");
    const moved = await reassignCategory(db, drinks.id, food.id);
    expect(moved).toBe(1);
    expect((await db.transactions.get(t.id))!.entries.find((e) => e.role === "expense")!.categoryId).toBe(food.id);
    expect((await db.categories.get(drinks.id))!.isArchived).toBe(true);
    expect(await balance(a.id)).toBe("950");
    // 收入／支出不能互相指定
    const salary = await cat("income", "薪資");
    const x = await createCategory(db, { kind: "expense", name: "x", parentId: null, icon: "", color: "" });
    await expect(reassignCategory(db, x.id, salary.id)).rejects.toThrow();
  });

  it("未使用的自訂分類可以刪除（軟刪除＋同步佇列）", async () => {
    const x = await createCategory(db, { kind: "expense", name: "暫時", parentId: null, icon: "", color: "" });
    await deleteCategory(db, x.id);
    expect((await db.categories.get(x.id))!.deletedAt).not.toBeNull();
    const ops = await db.syncQueue.where("recordId").equals(x.id).toArray();
    expect(ops.map((o) => o.op)).toEqual(["upsert", "delete"]);
  });

  it("排序只更新有變動的分類", async () => {
    const list = (await db.categories.where("kind").equals("expense").toArray()).sort((a, b) => a.sortOrder - b.sortOrder);
    const ids = list.map((c: Category) => c.id);
    [ids[0], ids[1]] = [ids[1], ids[0]];
    const before = await db.syncQueue.count();
    await reorderCategories(db, ids);
    expect((await db.syncQueue.count()) - before).toBe(2);
    expect((await db.categories.get(ids[0]))!.sortOrder).toBe(0);
  });
});

describe("標籤", () => {
  it("名稱不可重複；刪除時從交易移除", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const work = await createTag(db, { name: "工作", color: "#00f" });
    await expect(createTag(db, { name: "工作", color: "#00f" })).rejects.toThrow("已經有");
    const t = await expense(a.id, (await cat("expense")).id, "30", { tagIds: [work.id] });
    await updateTag(db, work.id, { isArchived: true });
    // 封存的同名標籤再次建立＝取消封存
    const again = await createTag(db, { name: "工作", color: "#00f" });
    expect(again.id).toBe(work.id);
    expect(again.isArchived).toBe(false);
    const removed = await deleteTag(db, work.id);
    expect(removed).toBe(1);
    expect((await db.transactions.get(t.id))!.tagIds).toEqual([]);
    expect(await balance(a.id)).toBe("970");
  });
});

describe("帳戶刪除保護", () => {
  it("有交易的帳戶不能刪除，沒有交易的可以", async () => {
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const b = await createAccount(db, { ...baseAcc, name: "B" });
    await expense(a.id, (await cat("expense")).id, "1");
    await expect(deleteAccount(db, a.id)).rejects.toThrow("封存");
    await deleteAccount(db, b.id);
    expect((await db.accounts.get(b.id))!.deletedAt).not.toBeNull();
  });
});
