/**
 * 首次登入：把訪客模式（pfm-local）的資料複製到帳號資料庫（pfm-user-<uid>）。
 * - 原訪客資料庫保留不動，直到使用者自己決定移除。
 * - 複製的資料標記為「從未同步」並排入佇列；開啟雲端同步時與雲端合併
 *   （預設分類依 systemKey／名稱對應，見 mergeDuplicateCategories）。
 * - 訪客的預設分類若與帳號資料庫中尚未同步的預設分類重複，以帳號資料庫為準並改寫引用。
 */
import type { SyncableRecord } from "@/lib/domain/types";
import { addedCount, mergeDataset, type Dataset } from "@/lib/data/merge";
import { FinanceDB, GUEST_DB_NAME, databaseExists } from "@/lib/db/local-db";
import { SYNC_ENTITIES } from "@/lib/sync/mapping";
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

export async function importGuestData(target: FinanceDB, guest?: FinanceDB): Promise<number> {
  const src = guest ?? new FinanceDB(GUEST_DB_NAME);
  try {
    const data: Dataset = {};
    for (const e of SYNC_ENTITIES) data[e] = await src.table<SyncableRecord, string>(e).toArray();
    const r = await mergeDataset(target, data);
    const copied = addedCount(r);
    await target.meta.put({ key: GUEST_IMPORT_KEY, value: { at: nowISO(), copied } });
    return copied;
  } finally {
    if (!guest) src.close();
  }
}
