/**
 * 本機資料存取層。所有寫入都在同一個 Dexie transaction 內：
 *   1. 更新資料表（revision + 1）
 *   2. 寫入 syncQueue（待同步佇列 / outbox）
 * 刪除一律為軟刪除（Tombstone），確保刪除可以同步到其他裝置。
 * 即使尚未啟用雲端同步也會寫入佇列；啟用同步時才會送出。
 */
import type {
  Account,
  Category,
  SyncEntity,
  SyncableRecord,
  Transaction,
  TransactionEntry,
  TransactionKind,
  UserSettings,
} from "@/lib/domain/types";
import { validateEntries } from "@/lib/finance/ledger";
import { buildDefaultCategories, defaultSettings } from "@/lib/db/defaults";
import type { FinanceDB } from "@/lib/db/local-db";
import { uuid } from "@/lib/utils/id";
import { nowISO } from "@/lib/utils/time";

type Base = Omit<SyncableRecord, "id">;

export function newRecordBase(now = nowISO()): Base {
  return { createdAt: now, updatedAt: now, revision: 1, syncedRevision: null, deletedAt: null };
}

async function enqueue(
  db: FinanceDB,
  entity: SyncEntity,
  record: SyncableRecord,
  op: "upsert" | "delete",
) {
  await db.syncQueue.add({
    opId: uuid(),
    entity,
    recordId: record.id,
    op,
    revision: record.revision,
    createdAt: nowISO(),
    attempts: 0,
    lastError: null,
    status: "pending",
  });
}

/** 首次開啟時建立預設分類與設定；已存在則不動任何資料 */
export async function ensureSeeded(db: FinanceDB): Promise<void> {
  await db.transaction("rw", db.categories, db.settings, db.meta, db.syncQueue, async () => {
    const seeded = await db.meta.get("seeded_v1");
    if (seeded) return;
    const now = nowISO();
    const cats = buildDefaultCategories((kind, s, order) => ({
      ...newRecordBase(now),
      id: uuid(),
      kind,
      name: s.name,
      parentId: null,
      icon: s.icon,
      color: s.color,
      sortOrder: order,
      isHidden: false,
      isArchived: false,
      systemKey: s.systemKey ?? null,
    }));
    if ((await db.categories.count()) === 0) {
      await db.categories.bulkAdd(cats);
      for (const c of cats) await enqueue(db, "categories", c, "upsert");
    }
    if (!(await db.settings.get("settings"))) await db.settings.put(defaultSettings(now));
    await db.meta.put({ key: "seeded_v1", value: now });
  });
}

// ------------------------------------------------------------------ 帳戶

export type AccountInput = Omit<Account, keyof SyncableRecord>;

export async function createAccount(db: FinanceDB, input: AccountInput): Promise<Account> {
  const account: Account = { ...newRecordBase(), id: uuid(), ...input };
  await db.transaction("rw", db.accounts, db.syncQueue, async () => {
    await db.accounts.add(account);
    await enqueue(db, "accounts", account, "upsert");
  });
  return account;
}

export async function updateAccount(db: FinanceDB, id: string, patch: Partial<AccountInput>) {
  await db.transaction("rw", db.accounts, db.syncQueue, async () => {
    const cur = await db.accounts.get(id);
    if (!cur) throw new Error("找不到帳戶");
    const next: Account = { ...cur, ...patch, revision: cur.revision + 1, updatedAt: nowISO() };
    await db.accounts.put(next);
    await enqueue(db, "accounts", next, "upsert");
  });
}

// ------------------------------------------------------------------ 分類

export async function updateCategory(db: FinanceDB, id: string, patch: Partial<Category>) {
  await db.transaction("rw", db.categories, db.syncQueue, async () => {
    const cur = await db.categories.get(id);
    if (!cur) throw new Error("找不到分類");
    const next: Category = { ...cur, ...patch, id, revision: cur.revision + 1, updatedAt: nowISO() };
    await db.categories.put(next);
    await enqueue(db, "categories", next, "upsert");
  });
}

// ------------------------------------------------------------------ 交易

export interface TransactionInput {
  kind: TransactionKind;
  title: string;
  occurredAt: string;
  occurredDate: string;
  entries: TransactionEntry[];
  note?: string;
  tagIds?: string[];
  fxRate?: string | null;
  externalId?: string | null;
  source?: Transaction["source"];
  refundOfId?: string | null;
}

export async function createTransaction(db: FinanceDB, input: TransactionInput): Promise<Transaction> {
  validateEntries(input.kind, input.entries);
  const tx: Transaction = {
    ...newRecordBase(),
    id: uuid(),
    kind: input.kind,
    title: input.title.trim(),
    occurredAt: input.occurredAt,
    occurredDate: input.occurredDate,
    entries: input.entries,
    fxRate: input.fxRate ?? null,
    note: input.note ?? "",
    tagIds: input.tagIds ?? [],
    investmentTradeId: null,
    recurringRuleId: null,
    installmentPlanId: null,
    refundOfId: input.refundOfId ?? null,
    externalId: input.externalId ?? null,
    source: input.source ?? "app",
  };
  await db.transaction("rw", db.transactions, db.syncQueue, async () => {
    if (tx.externalId) {
      const dup = await db.transactions.where("externalId").equals(tx.externalId).first();
      if (dup) throw new Error("這筆交易已經存在（重複提交）");
    }
    await db.transactions.add(tx);
    await enqueue(db, "transactions", tx, "upsert");
  });
  return tx;
}

export async function updateTransaction(
  db: FinanceDB,
  id: string,
  patch: Partial<TransactionInput>,
): Promise<void> {
  await db.transaction("rw", db.transactions, db.syncQueue, async () => {
    const cur = await db.transactions.get(id);
    if (!cur || cur.deletedAt) throw new Error("找不到交易");
    if (cur.investmentTradeId) throw new Error("投資相關交易請從投資頁面修改");
    const next: Transaction = { ...cur, ...patch, id, revision: cur.revision + 1, updatedAt: nowISO() };
    validateEntries(next.kind, next.entries);
    await db.transactions.put(next);
    await enqueue(db, "transactions", next, "upsert");
  });
}

/** 軟刪除。投資相關交易需由投資模組一併刪除，避免資料不一致。 */
export async function deleteTransactions(db: FinanceDB, ids: string[]): Promise<void> {
  await db.transaction("rw", db.transactions, db.syncQueue, async () => {
    const now = nowISO();
    for (const id of ids) {
      const cur = await db.transactions.get(id);
      if (!cur || cur.deletedAt) continue;
      if (cur.investmentTradeId) throw new Error("投資相關交易請從投資頁面刪除");
      const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
      await db.transactions.put(next);
      await enqueue(db, "transactions", next, "delete");
    }
  });
}

/** 復原軟刪除（例如「已刪除，復原」提示） */
export async function restoreTransactions(db: FinanceDB, ids: string[]): Promise<void> {
  await db.transaction("rw", db.transactions, db.syncQueue, async () => {
    for (const id of ids) {
      const cur = await db.transactions.get(id);
      if (!cur || !cur.deletedAt) continue;
      const next = { ...cur, deletedAt: null, updatedAt: nowISO(), revision: cur.revision + 1 };
      await db.transactions.put(next);
      await enqueue(db, "transactions", next, "upsert");
    }
  });
}

// ------------------------------------------------------------------ 設定

export async function updateSettings(db: FinanceDB, patch: Partial<UserSettings>) {
  const cur = (await db.settings.get("settings")) ?? defaultSettings(nowISO());
  await db.settings.put({ ...cur, ...patch, id: "settings", updatedAt: nowISO() });
}
