import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, createTag, createTransaction, ensureSeeded, updateSettings } from "@/lib/db/repository";
import { buildExpenseEntries } from "@/lib/finance/ledger";
import {
  backupReminderDue,
  createBackup,
  markBackedUp,
  parseBackup,
  previewRestore,
  restoreBackup,
  snoozeBackupReminder,
  summarizeBackup,
  undoRestore,
} from "@/lib/data/backup";

let n = 0;
async function device() {
  const db = new FinanceDB(`backup-${++n}`);
  await ensureSeeded(db);
  return db;
}
const baseAcc = {
  type: "cash" as const, currency: "TWD", openingBalance: "1000", openingDate: "2026-01-01", icon: "wallet",
  color: "#000", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
};
async function expense(db: FinanceDB, accountId: string, amount: string, title = "午餐", tagIds: string[] = []) {
  const food = (await db.categories.filter((c) => c.kind === "expense" && c.name === "餐飲").first())!;
  return createTransaction(db, {
    kind: "expense", title, occurredAt: "2026-12-12T12:00:00+08:00", occurredDate: "2026-12-12", tagIds,
    entries: buildExpenseEntries({ accountId, categoryId: food.id, amount, currency: "TWD" }),
  });
}
const live = async (db: FinanceDB) => (await db.transactions.toArray()).filter((t) => !t.deletedAt);
const roundTrip = async (db: FinanceDB, photos = false) => {
  const r = parseBackup(JSON.stringify(await createBackup(db, { photos })));
  expect(r.errors).toEqual([]);
  return r.file!;
};

describe("備份檔", () => {
  it("包含完整關聯資料與格式版本，可讀回", async () => {
    const db = await device();
    const acc = await createAccount(db, { ...baseAcc, name: "錢包" });
    const tag = await createTag(db, { name: "旅行", color: "#f00" });
    const t = await expense(db, acc.id, "120", "午餐", [tag.id]);
    await db.attachments.add({
      id: "ph1", transactionId: t.id, blob: new Blob([new Uint8Array([1, 2, 3, 250])], { type: "image/jpeg" }),
      mime: "image/jpeg", size: 4, width: 1, height: 1, createdAt: "2026-12-12T00:00:00Z",
    });
    const file = await roundTrip(db, true);
    expect(file.schemaVersion).toBe(1);
    expect(file.data.settings).toHaveLength(1);
    const s = summarizeBackup(file);
    expect(s.counts).toMatchObject({ accounts: 1, categories: 19, tags: 1, transactions: 1, attachments: 1 });
    expect(s.firstDate).toBe("2026-12-12");

    // 照片能還原成相同內容
    const other = new FinanceDB(`backup-${++n}`);
    await restoreBackup(other, file, "overwrite");
    const ph = (await other.attachments.get("ph1"))!;
    expect([...new Uint8Array(await ph.blob.arrayBuffer())]).toEqual([1, 2, 3, 250]);
  });

  it("拒絕錯誤或不完整的檔案，並說明原因", async () => {
    expect(parseBackup("not json").errors[0]).toContain("JSON");
    expect(parseBackup(JSON.stringify({ hello: 1 })).errors[0]).toContain("不是本 App");
    expect(parseBackup(JSON.stringify({ format: "pfm-backup", schemaVersion: 99, data: {} })).errors[0]).toContain("較新版本");

    const db = await device();
    const acc = await createAccount(db, { ...baseAcc, name: "錢包" });
    await expense(db, acc.id, "50");
    const file = await createBackup(db);
    file.data.accounts = []; // 交易引用的帳戶不見了
    const bad = parseBackup(JSON.stringify(file));
    expect(bad.file).toBeNull();
    expect(bad.errors[0]).toContain("帳戶不在備份中");

    const file2 = await createBackup(db);
    (file2.data.transactions[0] as unknown as { entries: { amount: string }[] }).entries[0].amount = "-49";
    expect(parseBackup(JSON.stringify(file2)).errors[0]).toContain("午餐");
  });
});

describe("還原", () => {
  it("合併：只加入沒有的資料，同名分類與標籤沿用目前的，可重複執行", async () => {
    const a = await device();
    const acc = await createAccount(a, { ...baseAcc, name: "錢包" });
    const tagA = await createTag(a, { name: "旅行", color: "#f00" });
    const t = await expense(a, acc.id, "120", "午餐", [tagA.id]);
    const file = await roundTrip(a);

    const b = await device(); // 另一台：自己的預設分類與同名標籤
    const tagB = await createTag(b, { name: "旅行", color: "#00f" });
    const own = await createAccount(b, { ...baseAcc, name: "銀行" });
    await expense(b, own.id, "30", "咖啡");

    const preview = await previewRestore(b, file, "merge");
    expect(preview.mode === "merge" && preview.merge.added).toEqual({ accounts: 1, transactions: 1 });
    expect(await b.transactions.count()).toBe(1); // 預覽不寫入

    await restoreBackup(b, file, "merge");
    expect(await b.categories.count()).toBe(19);
    expect(await b.tags.count()).toBe(1);
    const merged = (await b.transactions.get(t.id))!;
    expect(merged.tagIds).toEqual([tagB.id]);
    const food = (await b.categories.filter((c) => c.name === "餐飲").first())!;
    expect(merged.entries[1].categoryId).toBe(food.id);
    expect(merged.syncedRevision).toBeNull();
    expect(await b.syncQueue.where("recordId").equals(t.id).count()).toBe(1);

    const again = await restoreBackup(b, file, "merge");
    expect(again.mode === "merge" && again.merge.added).toEqual({});
    expect((await live(b)).length).toBe(2);
  });

  it("覆蓋：與備份完全相同，多出的資料改為軟刪除，可復原到還原前", async () => {
    const db = await device();
    const acc = await createAccount(db, { ...baseAcc, name: "錢包" });
    const kept = await expense(db, acc.id, "100", "早餐");
    const file = await roundTrip(db);

    const extra = await expense(db, acc.id, "999", "多出來的");
    await db.transactions.update(kept.id, { title: "改過的早餐", revision: kept.revision + 1 });

    const preview = await previewRestore(db, file, "overwrite");
    expect(preview.mode === "overwrite" && preview.overwrite).toMatchObject({ added: 0, updated: 1, deleted: 1 });

    await restoreBackup(db, file, "overwrite");
    expect((await live(db)).map((t) => t.title)).toEqual(["早餐"]);
    const gone = (await db.transactions.get(extra.id))!;
    expect(gone.deletedAt).not.toBeNull(); // 軟刪除，不是清除
    expect((await db.transactions.get(kept.id))!.revision).toBe(kept.revision + 2);

    await undoRestore(db);
    expect((await live(db)).map((t) => t.title).sort()).toEqual(["多出來的", "改過的早餐"]);
  });

  it("雲端同步開啟時不能覆蓋", async () => {
    const db = await device();
    await updateSettings(db, { cloudSyncEnabled: true });
    const file = await roundTrip(db);
    await expect(restoreBackup(db, file, "overwrite")).rejects.toThrow("合併");
    await expect(undoRestore(db)).rejects.toThrow();
  });
});

describe("備份提醒", () => {
  it("純本機超過 30 天未備份才提醒；開啟同步、剛備份、稍後提醒時不提醒", async () => {
    const db = await device();
    const now = new Date("2027-02-01T00:00:00Z");
    expect(await backupReminderDue(db, now)).toBe(false); // 沒有任何交易
    const acc = await createAccount(db, { ...baseAcc, name: "錢包" });
    const t = await expense(db, acc.id, "10");
    await db.transactions.update(t.id, { createdAt: "2026-12-01T00:00:00Z" });
    expect(await backupReminderDue(db, now)).toBe(true);
    await markBackedUp(db, "2027-01-20T00:00:00Z");
    expect(await backupReminderDue(db, now)).toBe(false);
    await markBackedUp(db, "2026-12-20T00:00:00Z");
    expect(await backupReminderDue(db, now)).toBe(true);
    await snoozeBackupReminder(db, 7, now);
    expect(await backupReminderDue(db, now)).toBe(false);
    expect(await backupReminderDue(db, new Date("2027-02-09T00:00:00Z"))).toBe(true);
    await updateSettings(db, { cloudSyncEnabled: true });
    expect(await backupReminderDue(db, new Date("2027-02-09T00:00:00Z"))).toBe(false);
  });
});
