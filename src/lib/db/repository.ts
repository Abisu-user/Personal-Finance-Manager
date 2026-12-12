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
  CategoryKind,
  SyncEntity,
  SyncableRecord,
  Transaction,
  TransactionEntry,
  TransactionKind,
  Tag,
  UserSettings,
} from "@/lib/domain/types";
import {
  LedgerError,
  buildAdjustmentEntries,
  buildRefundEntries,
  recategorizeEntries,
  refundableAmount,
  validateEntries,
} from "@/lib/finance/ledger";
import { dec } from "@/lib/money/decimal";
import { txAccountIds, txCategoryIds } from "@/lib/finance/query";
import { buildDefaultCategories, defaultSettings } from "@/lib/db/defaults";
import type { FinanceDB } from "@/lib/db/local-db";
import { uuid } from "@/lib/utils/id";
import { localDate, localTime, nowISO, toOccurredAt } from "@/lib/utils/time";

type Base = Omit<SyncableRecord, "id">;

export function newRecordBase(now = nowISO()): Base {
  return { createdAt: now, updatedAt: now, revision: 1, syncedRevision: null, deletedAt: null };
}

export async function enqueue(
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

/** 依傳入順序重新設定 sortOrder（只寫入有變動的帳戶） */
export async function reorderAccounts(db: FinanceDB, orderedIds: string[]) {
  await db.transaction("rw", db.accounts, db.syncQueue, async () => {
    for (const [i, id] of orderedIds.entries()) {
      const cur = await db.accounts.get(id);
      if (!cur || cur.sortOrder === i) continue;
      const next = { ...cur, sortOrder: i, revision: cur.revision + 1, updatedAt: nowISO() };
      await db.accounts.put(next);
      await enqueue(db, "accounts", next, "upsert");
    }
  });
}

/** 刪除保護：帳戶仍被有效交易使用時不可刪除，只能封存。 */
export async function deleteAccount(db: FinanceDB, id: string) {
  await db.transaction("rw", db.accounts, db.transactions, db.settings, db.syncQueue, async () => {
    const cur = await db.accounts.get(id);
    if (!cur || cur.deletedAt) return;
    const used = await db.transactions
      .filter((t) => !t.deletedAt && txAccountIds(t).includes(id))
      .count();
    if (used > 0) throw new LedgerError("account_in_use", `此帳戶有 ${used} 筆交易，只能封存不能刪除`);
    const now = nowISO();
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.accounts.put(next);
    await enqueue(db, "accounts", next, "delete");
    const s = await db.settings.get("settings");
    if (s && (s.defaultAccountId === id || s.lastUsedAccountId === id)) {
      await db.settings.put({
        ...s,
        defaultAccountId: s.defaultAccountId === id ? null : s.defaultAccountId,
        lastUsedAccountId: s.lastUsedAccountId === id ? null : s.lastUsedAccountId,
        updatedAt: now,
      });
    }
  });
}

// ------------------------------------------------------------------ 分類

export interface CategoryInput {
  kind: CategoryKind;
  name: string;
  parentId: string | null;
  icon: string;
  color: string;
}

/** 分類最多兩層：子分類的父分類必須是同種類的頂層分類 */
async function assertValidParent(db: FinanceDB, kind: CategoryKind, parentId: string | null, selfId?: string) {
  if (!parentId) return;
  if (parentId === selfId) throw new LedgerError("category_parent", "分類不能以自己為父分類");
  const parent = await db.categories.get(parentId);
  if (!parent || parent.deletedAt) throw new LedgerError("category_parent", "找不到父分類");
  if (parent.kind !== kind) throw new LedgerError("category_parent", "父分類的收入／支出種類不同");
  if (parent.parentId) throw new LedgerError("category_parent", "子分類下不能再建立子分類");
  if (selfId) {
    const hasChildren = await db.categories.where("parentId").equals(selfId).filter((c) => !c.deletedAt).count();
    if (hasChildren) throw new LedgerError("category_parent", "已有子分類的分類不能變成子分類");
  }
}

export async function createCategory(db: FinanceDB, input: CategoryInput): Promise<Category> {
  const name = input.name.trim();
  if (!name) throw new LedgerError("category_name", "請輸入分類名稱");
  return db.transaction("rw", db.categories, db.syncQueue, async () => {
    await assertValidParent(db, input.kind, input.parentId);
    const siblings = await db.categories.filter((c) => c.kind === input.kind && c.parentId === input.parentId).toArray();
    const category: Category = {
      ...newRecordBase(),
      id: uuid(),
      kind: input.kind,
      name,
      parentId: input.parentId,
      icon: input.icon,
      color: input.color,
      sortOrder: siblings.reduce((m, c) => Math.max(m, c.sortOrder + 1), 0),
      isHidden: false,
      isArchived: false,
      systemKey: null,
    };
    await db.categories.add(category);
    await enqueue(db, "categories", category, "upsert");
    return category;
  });
}

export async function updateCategory(db: FinanceDB, id: string, patch: Partial<Category>) {
  await db.transaction("rw", db.categories, db.syncQueue, async () => {
    const cur = await db.categories.get(id);
    if (!cur) throw new Error("找不到分類");
    if (patch.kind && patch.kind !== cur.kind) throw new LedgerError("category_kind", "分類的收入／支出種類不能修改");
    if (patch.name !== undefined && !patch.name.trim()) throw new LedgerError("category_name", "請輸入分類名稱");
    if (cur.systemKey && patch.isArchived) throw new LedgerError("category_system", "系統分類可以改名或隱藏，但不能封存");
    if (patch.parentId !== undefined && patch.parentId !== cur.parentId)
      await assertValidParent(db, cur.kind, patch.parentId, id);
    const next: Category = {
      ...cur,
      ...patch,
      name: (patch.name ?? cur.name).trim(),
      id,
      revision: cur.revision + 1,
      updatedAt: nowISO(),
    };
    await db.categories.put(next);
    await enqueue(db, "categories", next, "upsert");
  });
}

export async function reorderCategories(db: FinanceDB, orderedIds: string[]) {
  await db.transaction("rw", db.categories, db.syncQueue, async () => {
    for (const [i, id] of orderedIds.entries()) {
      const cur = await db.categories.get(id);
      if (!cur || cur.sortOrder === i) continue;
      const next = { ...cur, sortOrder: i, revision: cur.revision + 1, updatedAt: nowISO() };
      await db.categories.put(next);
      await enqueue(db, "categories", next, "upsert");
    }
  });
}

/**
 * 重新指定分類：把使用 fromId 的交易全部改到 toId，並封存 fromId。
 * 交易不會失去分類；同一 Dexie transaction 內完成，失敗時全部不生效。
 * 回傳被改動的交易筆數。
 */
export async function reassignCategory(db: FinanceDB, fromId: string, toId: string): Promise<number> {
  if (fromId === toId) throw new LedgerError("category_reassign", "請選擇另一個分類");
  return db.transaction("rw", db.categories, db.transactions, db.settings, db.syncQueue, async () => {
    const [from, to] = await Promise.all([db.categories.get(fromId), db.categories.get(toId)]);
    if (!from || !to || to.deletedAt || to.isArchived) throw new LedgerError("category_reassign", "找不到目標分類");
    if (from.kind !== to.kind) throw new LedgerError("category_reassign", "只能重新指定到同種類（收入／支出）的分類");
    if (from.systemKey) throw new LedgerError("category_system", "系統分類不能被封存");
    const children = await db.categories.where("parentId").equals(fromId).filter((c) => !c.deletedAt && !c.isArchived).count();
    if (children) throw new LedgerError("category_reassign", "請先處理此分類底下的子分類");
    const now = nowISO();
    const txs = await db.transactions.filter((t) => !t.deletedAt && txCategoryIds(t).includes(fromId)).toArray();
    for (const t of txs) {
      const next: Transaction = {
        ...t,
        entries: t.entries.map((e) => (e.role !== "account" && e.categoryId === fromId ? { ...e, categoryId: toId } : e)),
        revision: t.revision + 1,
        updatedAt: now,
      };
      validateEntries(next.kind, next.entries);
      await db.transactions.put(next);
      await enqueue(db, "transactions", next, "upsert");
    }
    const archived = { ...from, isArchived: true, revision: from.revision + 1, updatedAt: now };
    await db.categories.put(archived);
    await enqueue(db, "categories", archived, "upsert");
    const s = await db.settings.get("settings");
    if (s && Object.values(s.lastUsedCategoryId).includes(fromId)) {
      const last = { ...s.lastUsedCategoryId };
      for (const k of Object.keys(last) as CategoryKind[]) if (last[k] === fromId) delete last[k];
      await db.settings.put({ ...s, lastUsedCategoryId: last, updatedAt: now });
    }
    return txs.length;
  });
}

/** 刪除保護：只有沒有交易、沒有子分類的自訂分類可以刪除；其他請封存或重新指定。 */
export async function deleteCategory(db: FinanceDB, id: string) {
  await db.transaction("rw", db.categories, db.transactions, db.syncQueue, async () => {
    const cur = await db.categories.get(id);
    if (!cur || cur.deletedAt) return;
    if (cur.systemKey) throw new LedgerError("category_system", "系統分類不能刪除");
    const children = await db.categories.where("parentId").equals(id).filter((c) => !c.deletedAt).count();
    if (children) throw new LedgerError("category_in_use", "請先刪除或移動子分類");
    const used = await db.transactions.filter((t) => !t.deletedAt && txCategoryIds(t).includes(id)).count();
    if (used) throw new LedgerError("category_in_use", `此分類有 ${used} 筆交易，請改用「重新指定」或封存`);
    const now = nowISO();
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.categories.put(next);
    await enqueue(db, "categories", next, "delete");
  });
}

// ------------------------------------------------------------------ 標籤

export async function createTag(db: FinanceDB, input: { name: string; color: string }): Promise<Tag> {
  const name = input.name.trim();
  if (!name) throw new LedgerError("tag_name", "請輸入標籤名稱");
  return db.transaction("rw", db.tags, db.syncQueue, async () => {
    const dup = await db.tags.filter((t) => !t.deletedAt && t.name === name).first();
    if (dup) {
      if (!dup.isArchived) throw new LedgerError("tag_duplicate", `已經有「${name}」標籤`);
      const revived = { ...dup, isArchived: false, revision: dup.revision + 1, updatedAt: nowISO() };
      await db.tags.put(revived);
      await enqueue(db, "tags", revived, "upsert");
      return revived;
    }
    const tag: Tag = { ...newRecordBase(), id: uuid(), name, color: input.color, isArchived: false };
    await db.tags.add(tag);
    await enqueue(db, "tags", tag, "upsert");
    return tag;
  });
}

export async function updateTag(db: FinanceDB, id: string, patch: Partial<Pick<Tag, "name" | "color" | "isArchived">>) {
  await db.transaction("rw", db.tags, db.syncQueue, async () => {
    const cur = await db.tags.get(id);
    if (!cur || cur.deletedAt) throw new Error("找不到標籤");
    const name = (patch.name ?? cur.name).trim();
    if (!name) throw new LedgerError("tag_name", "請輸入標籤名稱");
    if (name !== cur.name) {
      const dup = await db.tags.filter((t) => !t.deletedAt && t.id !== id && t.name === name).first();
      if (dup) throw new LedgerError("tag_duplicate", `已經有「${name}」標籤`);
    }
    const next = { ...cur, ...patch, name, revision: cur.revision + 1, updatedAt: nowISO() };
    await db.tags.put(next);
    await enqueue(db, "tags", next, "upsert");
  });
}

/** 刪除標籤：同時從所有交易移除（交易本身不受影響），屬於明確的使用者操作。 */
export async function deleteTag(db: FinanceDB, id: string): Promise<number> {
  return db.transaction("rw", db.tags, db.transactions, db.syncQueue, async () => {
    const cur = await db.tags.get(id);
    if (!cur || cur.deletedAt) return 0;
    const now = nowISO();
    const txs = await db.transactions.where("tagIds").equals(id).toArray();
    for (const t of txs) {
      const next = { ...t, tagIds: t.tagIds.filter((x) => x !== id), revision: t.revision + 1, updatedAt: now };
      await db.transactions.put(next);
      await enqueue(db, "transactions", next, "upsert");
    }
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.tags.put(next);
    await enqueue(db, "tags", next, "delete");
    return txs.filter((t) => !t.deletedAt).length;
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

/**
 * 複製交易：建立內容相同的新交易，預設日期時間為現在。
 * 不複製 externalId、關聯的重複規則或分期計畫，避免重複觸發。
 */
export async function duplicateTransaction(
  db: FinanceDB,
  id: string,
  when: { date: string; time: string } = { date: localDate(), time: localTime() },
): Promise<Transaction> {
  const cur = await db.transactions.get(id);
  if (!cur || cur.deletedAt) throw new Error("找不到交易");
  if (cur.investmentTradeId) throw new Error("投資相關交易請從投資頁面新增");
  return createTransaction(db, {
    kind: cur.kind,
    title: cur.title,
    occurredAt: toOccurredAt(when.date, when.time),
    occurredDate: when.date,
    entries: cur.entries.map((e) => ({ ...e })),
    note: cur.note,
    tagIds: [...cur.tagIds],
    fxRate: cur.fxRate,
    refundOfId: cur.refundOfId,
  });
}

/**
 * 批次改分類。只處理收入／支出／退款且分類種類相符的交易；
 * 其他交易（轉帳、投資等）略過並回報筆數。全部在同一個 transaction 內完成。
 */
export async function batchSetCategory(
  db: FinanceDB,
  ids: string[],
  categoryId: string,
): Promise<{ updated: number; skipped: number }> {
  return db.transaction("rw", db.transactions, db.categories, db.syncQueue, async () => {
    const cat = await db.categories.get(categoryId);
    if (!cat || cat.deletedAt) throw new Error("找不到分類");
    let updated = 0;
    let skipped = 0;
    const now = nowISO();
    for (const id of ids) {
      const cur = await db.transactions.get(id);
      if (!cur || cur.deletedAt) continue;
      let entries: TransactionEntry[];
      try {
        if (cur.investmentTradeId) throw new Error();
        entries = recategorizeEntries(cur, categoryId, cat.kind);
      } catch {
        skipped++;
        continue;
      }
      const next: Transaction = { ...cur, entries, revision: cur.revision + 1, updatedAt: now };
      await db.transactions.put(next);
      await enqueue(db, "transactions", next, "upsert");
      updated++;
    }
    return { updated, skipped };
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

// ------------------------------------------------------------------ 餘額調整與退款

/** 餘額調整：留下一筆 balance_adjustment 交易（delta 為資產口徑，可為負） */
export async function adjustAccountBalance(db: FinanceDB, account: Account, delta: string, note = "") {
  return createTransaction(db, {
    kind: "balance_adjustment",
    title: "餘額調整",
    occurredAt: toOccurredAt(localDate(), localTime()),
    occurredDate: localDate(),
    note,
    entries: buildAdjustmentEntries({ accountId: account.id, amount: delta, currency: account.currency }),
  });
}

/**
 * 退款：沖銷原支出（負的支出），退回原帳戶（信用卡則減少欠款）。
 * 累計退款不得超過原支出。
 */
export async function createRefund(
  db: FinanceDB,
  originalId: string,
  p: { amount: string; date: string; time: string; note?: string },
): Promise<Transaction> {
  const original = await db.transactions.get(originalId);
  if (!original || original.deletedAt || original.kind !== "expense") throw new Error("只能對支出交易退款");
  const prior = await db.transactions.filter((t) => t.refundOfId === originalId).toArray();
  const remaining = refundableAmount(original, prior);
  if (dec(p.amount).gt(remaining)) throw new Error(`最多可退款 ${remaining.toFixed()}`);
  const acc = original.entries.find((e) => e.role === "account");
  const exp = original.entries.find((e) => e.role === "expense");
  if (!acc?.accountId || !exp?.categoryId) throw new Error("原交易資料不完整");
  return createTransaction(db, {
    kind: "refund",
    title: `退款：${original.title || "支出"}`,
    occurredAt: toOccurredAt(p.date, p.time),
    occurredDate: p.date,
    note: p.note ?? "",
    tagIds: original.tagIds,
    refundOfId: originalId,
    entries: buildRefundEntries({ accountId: acc.accountId, categoryId: exp.categoryId, amount: p.amount, currency: acc.currency }),
  });
}
