import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import {
  createAccount,
  createTransaction,
  deleteTransactions,
  ensureSeeded,
  updateAccount,
  updateCategory,
  updateTransaction,
} from "@/lib/db/repository";
import { buildExpenseEntries } from "@/lib/finance/ledger";
import {
  backoffMs,
  pendingRecordCount,
  resolveConflict,
  runSync,
  type PushOp,
  type PushResult,
  type SyncTransport,
} from "@/lib/sync/engine";
import { fromRow, toRow, type Row } from "@/lib/sync/mapping";
import type { Account, SyncEntity } from "@/lib/domain/types";

/** 模擬 sync_push / sync_pull 的記憶體伺服器（規則與 Migration 002 相同） */
class FakeServer implements SyncTransport {
  rows = new Map<string, Row & { server_seq: number }>();
  ops = new Map<string, PushResult>();
  seq = 0;
  failNext = false;
  pushCalls = 0;
  private key = (e: SyncEntity, id: unknown) => `${e}:${String(id)}`;

  seed(entity: SyncEntity, row: Row) {
    this.rows.set(this.key(entity, row.id), { ...row, server_seq: ++this.seq });
  }
  get(entity: SyncEntity, id: string) {
    return this.rows.get(this.key(entity, id));
  }
  async push(ops: PushOp[]): Promise<PushResult[]> {
    this.pushCalls++;
    if (this.failNext) {
      this.failNext = false;
      throw new Error("network");
    }
    return ops.map((op) => {
      const prev = this.ops.get(op.op_id);
      if (prev) return prev;
      const k = this.key(op.entity, op.row.id);
      const cur = this.rows.get(k);
      let res: PushResult;
      if (op.row.title === "__invalid__") {
        return { op_id: op.op_id, record_id: String(op.row.id), status: "error", message: "分錄不平衡" };
      }
      if (!cur || Number(cur.revision) === op.base_revision) {
        this.rows.set(k, { ...op.row, server_seq: ++this.seq });
        res = { op_id: op.op_id, record_id: String(op.row.id), status: "applied", revision: Number(op.row.revision) };
      } else {
        res = { op_id: op.op_id, record_id: String(op.row.id), status: "conflict", revision: Number(cur.revision), remote: cur };
      }
      this.ops.set(op.op_id, res);
      return res;
    });
  }
  async pull(entity: SyncEntity, after: number, limit: number): Promise<Row[]> {
    return [...this.rows.entries()]
      .filter(([k, r]) => k.startsWith(`${entity}:`) && r.server_seq > after)
      .map(([, r]) => ({ ...r, server_seq: String(r.server_seq) }))
      .sort((a, b) => Number(a.server_seq) - Number(b.server_seq))
      .slice(0, limit);
  }
}

let n = 0;
async function device(name: string) {
  const db = new FinanceDB(`sync-${name}-${++n}`);
  await ensureSeeded(db);
  return db;
}

const baseAcc = {
  type: "cash" as const, currency: "TWD", openingBalance: "1000", openingDate: "2026-01-01", icon: "wallet",
  color: "#000", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
};

async function expense(db: FinanceDB, accountId: string, amount: string, title = "午餐") {
  const food = (await db.categories.filter((c) => c.kind === "expense" && c.name === "餐飲").first())!;
  return createTransaction(db, {
    kind: "expense", title, occurredAt: "2026-12-12T12:00:00+08:00", occurredDate: "2026-12-12",
    entries: buildExpenseEntries({ accountId, categoryId: food.id, amount, currency: "TWD" }),
  });
}

let server: FakeServer;
beforeEach(() => {
  server = new FakeServer();
});

describe("資料對應", () => {
  it("本機 → 雲端 → 本機 不失真，金額維持字串", async () => {
    const db = await device("map");
    const a = await createAccount(db, { ...baseAcc, name: "錢包", openingBalance: "1234.5678" });
    const row = toRow("accounts", a);
    expect(row.opening_balance).toBe("1234.5678");
    expect(row).not.toHaveProperty("user_id");
    const back = fromRow("accounts", { ...row, opening_balance: "1234.56780000", revision: "1" }) as Account;
    expect(back.openingBalance).toBe("1234.5678");
    expect(back.syncedRevision).toBe(1);
    expect({ ...back, syncedRevision: null }).toEqual(a);
  });

  it("舊版雲端帳戶類型對應到新類型", () => {
    const a = fromRow("accounts", { id: "x", account_type: "digital_account", opening_balance: "30000.00000000", revision: 1 }) as Account;
    expect(a.type).toBe("bank");
    expect(a.openingBalance).toBe("30000");
  });

  it("雲端 UTC 時間轉回台北時間格式", async () => {
    const db = await device("tz");
    const a = await createAccount(db, { ...baseAcc, name: "A" });
    const t = await expense(db, a.id, "1");
    const back = fromRow("transactions", { ...toRow("transactions", t), occurred_at: "2026-12-12T04:00:00+00:00" });
    expect((back as typeof t).occurredAt).toBe("2026-12-12T12:00:00+08:00");
  });
});

describe("推送與拉取", () => {
  it("首次同步：上傳本機資料，同一筆多次修改只送最新版本", async () => {
    const db = await device("a");
    const a = await createAccount(db, { ...baseAcc, name: "錢包" });
    await updateAccount(db, a.id, { name: "錢包2" });
    await updateAccount(db, a.id, { name: "錢包3" });
    const t = await expense(db, a.id, "100");
    expect(await pendingRecordCount(db)).toBe(19 + 2); // 19 個預設分類 + 帳戶 + 交易

    const r = await runSync(db, server);
    expect(r.applied).toBe(21);
    expect(server.get("accounts", a.id)?.name).toBe("錢包3");
    expect(server.get("accounts", a.id)?.revision).toBe(3);
    expect(await db.syncQueue.count()).toBe(0);
    expect((await db.accounts.get(a.id))!.syncedRevision).toBe(3);
    expect((await db.transactions.get(t.id))!.syncedRevision).toBe(1);
  });

  it("第二台裝置拉取到資料；刪除以 Tombstone 同步", async () => {
    const a = await device("a");
    const acc = await createAccount(a, { ...baseAcc, name: "錢包" });
    const t = await expense(a, acc.id, "100");
    await runSync(a, server);

    const b = await device("b");
    const r = await runSync(b, server);
    expect(r.merged).toBe(19); // B 的預設分類與雲端（A 上傳的）合併，不重複
    expect(await b.categories.count()).toBe(19);
    expect((await b.transactions.get(t.id))!.entries[0].amount).toBe("-100");
    // 交易引用的分類在 B 上存在
    const catId = (await b.transactions.get(t.id))!.entries[1].categoryId!;
    expect(await b.categories.get(catId)).toBeTruthy();

    await deleteTransactions(b, [t.id]);
    await runSync(b, server);
    await runSync(a, server);
    expect((await a.transactions.get(t.id))!.deletedAt).not.toBeNull();
  });

  it("增量拉取：游標之後沒有新資料就不重複下載", async () => {
    const a = await device("a");
    await runSync(a, server);
    const again = await runSync(a, server);
    expect(again.received).toBe(0);
    expect(again.applied).toBe(0);
  });

  it("網路錯誤不遺失佇列；重送使用相同 opId（idempotent）", async () => {
    const a = await device("a");
    await runSync(a, server);
    const acc = await createAccount(a, { ...baseAcc, name: "錢包" });
    server.failNext = true;
    await expect(runSync(a, server)).rejects.toThrow("network");
    expect(await a.syncQueue.count()).toBe(1);
    const opId = (await a.syncQueue.toArray())[0].opId;
    await runSync(a, server);
    expect(server.ops.has(opId)).toBe(true);
    expect((await a.accounts.get(acc.id))!.syncedRevision).toBe(1);
  });

  it("伺服器拒絕的資料標記失敗並指數退避，不影響其他資料", async () => {
    const a = await device("a");
    await runSync(a, server);
    const acc = await createAccount(a, { ...baseAcc, name: "錢包" });
    await expense(a, acc.id, "10", "__invalid__");
    const now = Date.now();
    const r = await runSync(a, server, now);
    expect(r.errors).toBe(1);
    expect(r.applied).toBe(1);
    const op = (await a.syncQueue.toArray())[0];
    expect(op.status).toBe("failed");
    expect(op.lastError).toBe("分錄不平衡");
    const calls = server.pushCalls;
    await runSync(a, server, now + 1000); // 退避期間不重送
    expect(server.pushCalls).toBe(calls);
    expect(backoffMs(1)).toBe(5000);
    expect(backoffMs(3)).toBe(20000);
    expect(backoffMs(99)).toBe(30 * 60_000);
  });
});

describe("衝突", () => {
  async function twoDevicesWithTx() {
    const a = await device("a");
    const acc = await createAccount(a, { ...baseAcc, name: "錢包" });
    const t = await expense(a, acc.id, "100");
    await runSync(a, server);
    const b = await device("b");
    await runSync(b, server);
    return { a, b, t };
  }

  it("兩台裝置修改同一筆交易 → 不覆蓋，等待使用者選擇；選本機後覆蓋雲端", async () => {
    const { a, b, t } = await twoDevicesWithTx();
    await updateTransaction(a, t.id, { title: "A 改的" });
    await updateTransaction(b, t.id, { title: "B 改的" });
    await runSync(a, server);
    const r = await runSync(b, server);
    expect(r.conflicts).toBe(1);
    expect(server.get("transactions", t.id)?.title).toBe("A 改的");
    expect((await b.transactions.get(t.id))!.title).toBe("B 改的");
    expect(await b.syncConflicts.count()).toBe(1);
    expect(await pendingRecordCount(b)).toBe(0); // 衝突項目不算待送

    const c = (await b.syncConflicts.toArray())[0];
    expect((c.remote as typeof t).title).toBe("A 改的");
    await resolveConflict(b, c.id, "local");
    await runSync(b, server);
    expect(server.get("transactions", t.id)?.title).toBe("B 改的");
    await runSync(a, server);
    expect((await a.transactions.get(t.id))!.title).toBe("B 改的");
    expect(await b.syncConflicts.count()).toBe(0);
  });

  it("選擇雲端版本 → 本機改為雲端內容，佇列清空", async () => {
    const { a, b, t } = await twoDevicesWithTx();
    await deleteTransactions(a, [t.id]);
    await updateTransaction(b, t.id, { title: "B 改的" });
    await runSync(a, server);
    await runSync(b, server);
    const c = (await b.syncConflicts.toArray())[0];
    await resolveConflict(b, c.id, "remote");
    const local = (await b.transactions.get(t.id))!;
    expect(local.deletedAt).not.toBeNull(); // 刪除 vs 修改：使用者選擇保留刪除
    expect(local.syncedRevision).toBe(local.revision);
    expect(await b.syncQueue.count()).toBe(0);
  });

  it("分類衝突自動處理：revision 較大者勝出，相同時採用雲端", async () => {
    const a = await device("a");
    await runSync(a, server);
    const b = await device("b");
    await runSync(b, server);
    const food = (await a.categories.filter((c) => c.name === "餐飲").first())!;

    await updateCategory(a, food.id, { color: "#111111" });
    await updateCategory(b, food.id, { color: "#222222" });
    await runSync(a, server);
    await runSync(b, server); // 同為 revision 2 → 採用雲端
    expect((await b.categories.get(food.id))!.color).toBe("#111111");
    expect(await b.syncConflicts.count()).toBe(0);

    await updateCategory(b, food.id, { color: "#333333" });
    await updateCategory(b, food.id, { name: "吃飯" });
    await updateCategory(a, food.id, { color: "#444444" });
    await runSync(a, server);
    await runSync(b, server); // B revision 4 > 雲端 3 → 保留 B 並重新上傳
    await runSync(b, server);
    expect(server.get("categories", food.id)?.name).toBe("吃飯");
    expect(server.get("categories", food.id)?.color).toBe("#333333");
  });

  it("本機有未送出的修改時，拉取不會覆蓋本機", async () => {
    const { a, b, t } = await twoDevicesWithTx();
    await updateTransaction(a, t.id, { title: "A 改的" });
    await runSync(a, server);
    await updateTransaction(b, t.id, { title: "B 改的" });
    server.failNext = true;
    await expect(runSync(b, server)).rejects.toThrow();
    expect((await b.transactions.get(t.id))!.title).toBe("B 改的");
  });
});

describe("首次登入合併預設分類", () => {
  it("雲端舊版預設分類（其他支出、利息收入）依 systemKey／名稱對應，引用改指向雲端分類", async () => {
    // 雲端既有資料：Migration 002 已為舊預設分類補上 systemKey
    server.seed("categories", { id: "c-other", category_type: "expense", name: "其他支出", system_key: "expense_other", revision: 1, sort_order: 11 });
    server.seed("categories", { id: "c-food", category_type: "expense", name: "餐飲", system_key: null, revision: 1, sort_order: 1 });
    server.seed("categories", { id: "c-int", category_type: "income", name: "利息收入", system_key: "interest", revision: 1, sort_order: 5 });
    server.seed("accounts", { id: "acc-cloud", name: "台新銀行", account_type: "cash", currency: "TWD", opening_balance: "30000.00000000", opening_date: "2026-11-04", revision: 1 });

    const db = await device("first");
    const acc = await createAccount(db, { ...baseAcc, name: "錢包" });
    const t = await expense(db, acc.id, "50"); // 使用本機「餐飲」
    const r = await runSync(db, server);

    expect(r.merged).toBe(3);
    const cats = (await db.categories.toArray()).filter((c) => !c.deletedAt);
    expect(cats.filter((c) => c.kind === "expense" && c.systemKey === "expense_other")).toHaveLength(1);
    expect(cats.filter((c) => c.name === "餐飲")).toHaveLength(1);
    expect((await db.transactions.get(t.id))!.entries[1].categoryId).toBe("c-food");
    expect(server.get("transactions", t.id)!.entries).toEqual((await db.transactions.get(t.id))!.entries);
    expect((await db.accounts.get("acc-cloud"))!.openingBalance).toBe("30000");
    // 本機有、雲端沒有的系統分類（手續費、股息）會上傳
    expect([...server.rows.values()].some((x) => x.system_key === "fee")).toBe(true);
  });
});

describe("訪客資料匯入帳號", () => {
  it("複製訪客資料、預設分類不重複、引用改寫，訪客資料庫保留", async () => {
    const { importGuestData, summarizeGuestData } = await import("@/lib/sync/guest-import");
    const guest = await device("guest");
    const acc = await createAccount(guest, { ...baseAcc, name: "錢包" });
    const t = await expense(guest, acc.id, "80");
    expect(await summarizeGuestData(guest)).toEqual({ accounts: 1, transactions: 1, tags: 0 });

    const user = await device("user");
    const copied = await importGuestData(user, guest);
    expect(copied).toBe(2);
    expect(await user.categories.count()).toBe(19);
    const userFood = (await user.categories.filter((c) => c.name === "餐飲").first())!;
    expect((await user.transactions.get(t.id))!.entries[1].categoryId).toBe(userFood.id);
    expect(await guest.transactions.count()).toBe(1);
    expect(await importGuestData(user, guest)).toBe(0); // 重複匯入不會產生重複資料

    const r = await runSync(user, server);
    expect(server.get("transactions", t.id)).toBeTruthy();
    expect(r.errors).toBe(0);
  });
});
