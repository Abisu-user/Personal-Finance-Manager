/**
 * 首次登入：把訪客模式（pfm-local）的資料複製到帳號資料庫（pfm-user-<uid>）。
 * - 原訪客資料庫保留不動，直到使用者自己決定移除。
 * - 複製的資料標記為「從未同步」並排入佇列；開啟雲端同步時與雲端合併
 *   （預設分類依 systemKey／名稱對應，見 mergeDuplicateCategories）。
 * - 訪客的預設分類若與帳號資料庫中尚未同步的預設分類重複，以帳號資料庫為準並改寫引用。
 */
import type { Category, SyncEntity, SyncableRecord, Transaction } from "@/lib/domain/types";
import { FinanceDB, GUEST_DB_NAME, databaseExists } from "@/lib/db/local-db";
import { SYNC_ENTITIES } from "@/lib/sync/mapping";
import { uuid } from "@/lib/utils/id";
import { nowISO } from "@/lib/utils/time";

export const GUEST_IMPORT_KEY = "guestImport";

export interface GuestSummary {
  accounts: number;
  transactions: number;
  tags: number;
}

const live = <T extends SyncableRecord>(xs: T[]) => xs.filter((x) => !x.deletedAt);

export async function summarizeGuestData(guest?: FinanceDB): Promise<GuestSummary | null> {
  if (!guest && !(await databaseExists(GUEST_DB_NAME))) return null;
  const db = guest ?? new FinanceDB(GUEST_DB_NAME);
  try {
    const s: GuestSummary = {
      accounts: live(await db.accounts.toArray()).length,
      transactions: live(await db.transactions.toArray()).length,
      tags: live(await db.tags.toArray()).length,
    };
    return s.accounts + s.transactions + s.tags === 0 ? null : s;
  } finally {
    if (!guest) db.close();
  }
}

const sameCategory = (a: Category, b: Category) =>
  a.kind === b.kind && (a.systemKey && b.systemKey ? a.systemKey === b.systemKey : a.name === b.name) && !a.parentId === !b.parentId;

export async function importGuestData(target: FinanceDB, guest?: FinanceDB): Promise<number> {
  const src = guest ?? new FinanceDB(GUEST_DB_NAME);
  try {
    const data = {} as Record<SyncEntity, SyncableRecord[]>;
    for (const e of SYNC_ENTITIES) data[e] = await src.table<SyncableRecord, string>(e).toArray();

    let copied = 0;
    const tables = SYNC_ENTITIES.map((e) => target.table<SyncableRecord, string>(e));
    await target.transaction("rw", [...tables, target.syncQueue, target.meta], async () => {
      // 重複的預設分類：沿用帳號資料庫的那一筆
      const existing = await target.categories.toArray();
      const remap = new Map<string, string>();
      for (const c of data.categories as Category[]) {
        const match = existing.find((x) => x.id !== c.id && sameCategory(c, x));
        if (match && !c.parentId) remap.set(c.id, match.id);
      }
      const to = (id: string | null) => (id && remap.get(id)) || id;
      const now = nowISO();

      for (const entity of SYNC_ENTITIES) {
        for (const rec of data[entity]) {
          if (entity === "categories" && remap.has(rec.id)) continue;
          if (await target.table(entity).get(rec.id)) continue; // 已匯入過
          let next: SyncableRecord = { ...rec, syncedRevision: null };
          if (entity === "categories") next = { ...next, parentId: to((rec as Category).parentId) } as Category;
          if (entity === "transactions") {
            const t = rec as Transaction;
            next = { ...next, entries: t.entries.map((x) => ({ ...x, categoryId: to(x.categoryId) })) } as Transaction;
          }
          if (entity === "recurringRules" || entity === "installmentPlans") {
            const r = rec as SyncableRecord & { categoryId: string | null };
            next = { ...next, categoryId: to(r.categoryId) } as SyncableRecord;
          }
          await target.table(entity).put(next);
          await target.syncQueue.add({
            opId: uuid(),
            entity,
            recordId: next.id,
            op: next.deletedAt ? "delete" : "upsert",
            revision: next.revision,
            createdAt: now,
            attempts: 0,
            lastError: null,
            status: "pending",
          });
          copied++;
        }
      }
      await target.meta.put({ key: GUEST_IMPORT_KEY, value: { at: now, copied } });
    });
    return copied;
  } finally {
    if (!guest) src.close();
  }
}
