import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, createTransaction, deleteTransactions, ensureSeeded, restoreTransactions, updateTransaction } from "@/lib/db/repository";
import { buildExpenseEntries, computeAccountBalances } from "@/lib/finance/ledger";

let db: FinanceDB;
let i = 0;
beforeEach(async () => {
  db = new FinanceDB(`test-${++i}`);
  await ensureSeeded(db);
});

const acc = {
  name: "現金", type: "cash" as const, currency: "TWD", openingBalance: "1000", openingDate: "2026-01-01",
  icon: "wallet", color: "#000", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true,
  isArchived: false, hiddenOnDashboard: false,
};

describe("本機資料庫", () => {
  it("預設分類只建立一次", async () => {
    const n = await db.categories.count();
    expect(n).toBe(19);
    await ensureSeeded(db);
    expect(await db.categories.count()).toBe(19);
  });

  it("新增、修改、刪除、復原交易並寫入同步佇列", async () => {
    const a = await createAccount(db, acc);
    const cat = (await db.categories.where("kind").equals("expense").first())!;
    const t = await createTransaction(db, {
      kind: "expense", title: "午餐", occurredAt: "2026-12-12T12:00:00+08:00", occurredDate: "2026-12-12",
      entries: buildExpenseEntries({ accountId: a.id, categoryId: cat.id, amount: "120", currency: "TWD" }),
    });
    const bal = async () => computeAccountBalances(await db.accounts.toArray(), await db.transactions.toArray()).get(a.id)!.toFixed();
    expect(await bal()).toBe("880");

    await updateTransaction(db, t.id, { entries: buildExpenseEntries({ accountId: a.id, categoryId: cat.id, amount: "150", currency: "TWD" }) });
    expect(await bal()).toBe("850");
    expect((await db.transactions.get(t.id))!.revision).toBe(2);

    await deleteTransactions(db, [t.id]);
    expect(await bal()).toBe("1000");
    expect((await db.transactions.get(t.id))!.deletedAt).not.toBeNull();

    await restoreTransactions(db, [t.id]);
    expect(await bal()).toBe("850");

    const ops = await db.syncQueue.where("recordId").equals(t.id).toArray();
    expect(ops.map((o) => o.op)).toEqual(["upsert", "upsert", "delete", "upsert"]);
  });

  it("相同 externalId 不會重複建立", async () => {
    const a = await createAccount(db, acc);
    const cat = (await db.categories.where("kind").equals("expense").first())!;
    const input = {
      kind: "expense" as const, title: "捷徑", occurredAt: "2026-12-12T12:00:00+08:00", occurredDate: "2026-12-12",
      entries: buildExpenseEntries({ accountId: a.id, categoryId: cat.id, amount: "50", currency: "TWD" }), externalId: "abc",
    };
    await createTransaction(db, input);
    await expect(createTransaction(db, input)).rejects.toThrow();
    expect(await db.transactions.count()).toBe(1);
  });

  it("不平衡的分錄無法寫入", async () => {
    await expect(createTransaction(db, {
      kind: "expense", title: "x", occurredAt: "", occurredDate: "2026-12-12",
      entries: [{ role: "account", accountId: "a", categoryId: null, amount: "-10", currency: "TWD", baseAmount: "-10" }],
    })).rejects.toThrow();
  });
});
