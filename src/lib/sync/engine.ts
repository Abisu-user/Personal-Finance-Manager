/**
 * 同步引擎（與 UI、Supabase 無關，可單元測試）。
 *
 * 流程：push（送出佇列）→ pull（依 server_seq 游標增量拉取）。
 * 首次同步：pull → 合併同名／同 systemKey 的預設分類 → push → pull。
 *
 * 衝突（雲端 revision ≠ 本機 baseRevision）：
 *   - 分類、標籤：低風險，自動採用 revision 較大者（相同時採用雲端）。
 *   - 帳戶、交易、投資：寫入 syncConflicts，等待使用者在同步中心選擇。
 */
import type { Category, SyncConflict, SyncEntity, SyncOperation, SyncableRecord, Transaction } from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { fromRow, toRow, SYNC_ENTITIES, type Row } from "@/lib/sync/mapping";
import { uuid } from "@/lib/utils/id";
import { nowISO } from "@/lib/utils/time";

// ------------------------------------------------------------------ 傳輸層介面

export interface PushOp {
  op_id: string;
  entity: SyncEntity;
  base_revision: number | null;
  row: Row;
}

export interface PushResult {
  op_id: string;
  record_id: string;
  status: "applied" | "conflict" | "error";
  revision?: number;
  remote?: Row;
  message?: string;
}

export interface SyncTransport {
  push(ops: PushOp[]): Promise<PushResult[]>;
  pull(entity: SyncEntity, after: number, limit: number): Promise<Row[]>;
}

export const PUSH_BATCH = 200;
export const PULL_PAGE = 500;
const AUTO_RESOLVE: ReadonlySet<SyncEntity> = new Set(["categories", "tags", "recurringRules", "installmentPlans"]);

const cursorKey = (e: SyncEntity) => `syncCursor:${e}`;
export const FIRST_SYNC_KEY = "firstSyncDone";
export const LAST_SYNC_KEY = "lastSyncAt";

function table(db: FinanceDB, entity: SyncEntity) {
  return db.table<SyncableRecord, string>(entity);
}

const hasPending = (r: SyncableRecord) => r.revision !== r.syncedRevision;

/** 重試間隔：5 秒 × 2^(attempts-1)，最多 30 分鐘 */
export function backoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
}

async function enqueue(db: FinanceDB, entity: SyncEntity, record: SyncableRecord) {
  await db.syncQueue.add({
    opId: uuid(),
    entity,
    recordId: record.id,
    op: record.deletedAt ? "delete" : "upsert",
    revision: record.revision,
    createdAt: nowISO(),
    attempts: 0,
    lastError: null,
    status: "pending",
  });
}

// ------------------------------------------------------------------ push

export interface PushSummary {
  applied: number;
  conflicts: number;
  errors: number;
}

interface Group {
  entity: SyncEntity;
  recordId: string;
  latest: SyncOperation;
  seqs: number[];
}

/** 合併同一筆資料的多個佇列項目：只送最新狀態，opId 取最新一筆 */
function groupQueue(ops: SyncOperation[], now: number): Group[] {
  const map = new Map<string, Group>();
  for (const op of ops) {
    if (op.status === "conflict") continue;
    const key = `${op.entity}:${op.recordId}`;
    const g = map.get(key);
    if (!g) map.set(key, { entity: op.entity, recordId: op.recordId, latest: op, seqs: [op.seq!] });
    else {
      g.seqs.push(op.seq!);
      if (op.seq! > g.latest.seq!) g.latest = op;
    }
  }
  // 最新一筆仍在退避期間 → 這次不送
  return [...map.values()].filter(
    (g) => g.latest.status !== "failed" || !g.latest.nextAttemptAt || Date.parse(g.latest.nextAttemptAt) <= now,
  );
}

export async function pushPending(db: FinanceDB, transport: SyncTransport, now = Date.now()): Promise<PushSummary> {
  const summary: PushSummary = { applied: 0, conflicts: 0, errors: 0 };
  const queue = await db.syncQueue.orderBy("seq").toArray();
  const groups = groupQueue(queue, now);

  for (let i = 0; i < groups.length; i += PUSH_BATCH) {
    const batch = groups.slice(i, i + PUSH_BATCH);
    const sent = new Map<string, { group: Group; record: SyncableRecord }>();
    const ops: PushOp[] = [];
    for (const g of batch) {
      const record = await table(db, g.entity).get(g.recordId);
      if (!record) {
        await db.syncQueue.bulkDelete(g.seqs);
        continue;
      }
      // 若資料在佇列項目之後又被修改（理論上不會），以資料本身為準，換新的 opId
      const opId = g.latest.revision === record.revision ? g.latest.opId : uuid();
      sent.set(opId, { group: g, record });
      ops.push({ op_id: opId, entity: g.entity, base_revision: record.syncedRevision, row: toRow(g.entity, record) });
    }
    if (!ops.length) continue;

    const results = await transport.push(ops); // 網路錯誤直接拋出，佇列保持原樣
    for (const res of results) {
      const item = sent.get(res.op_id);
      if (!item) continue;
      const { group, record } = item;
      if (res.status === "applied") {
        summary.applied++;
        await db.transaction("rw", [table(db, group.entity), db.syncQueue], async () => {
          const cur = await table(db, group.entity).get(record.id);
          if (cur) await table(db, group.entity).put({ ...cur, syncedRevision: record.revision });
          await db.syncQueue.bulkDelete(group.seqs);
        });
      } else if (res.status === "conflict" && res.remote) {
        summary.conflicts++;
        await handleConflict(db, group.entity, record.id, fromRow(group.entity, res.remote), group.seqs);
      } else {
        summary.errors++;
        const attempts = group.latest.attempts + 1;
        await db.syncQueue.update(group.latest.seq!, {
          attempts,
          status: "failed",
          lastError: res.message ?? "未知錯誤",
          nextAttemptAt: new Date(now + backoffMs(attempts)).toISOString(),
        });
      }
    }
  }
  return summary;
}

// ------------------------------------------------------------------ 衝突

async function handleConflict(
  db: FinanceDB,
  entity: SyncEntity,
  recordId: string,
  remote: SyncableRecord,
  seqs: number[],
) {
  const t = table(db, entity);
  await db.transaction("rw", [t, db.syncQueue, db.syncConflicts], async () => {
    const local = await t.get(recordId);
    if (!local) return;
    // 自動產生的交易（重複交易、分期）使用固定 ID：另一台裝置已先產生同一筆時，直接採用雲端版本
    if (entity === "transactions" && isUntouchedGenerated(local as Transaction)) {
      await db.syncQueue.bulkDelete(seqs);
      await t.put(remote);
      return;
    }
    if (AUTO_RESOLVE.has(entity)) {
      await db.syncQueue.bulkDelete(seqs);
      if (local.revision > remote.revision) await keepLocalInTx(db, entity, local, remote);
      else await t.put(remote);
      return;
    }
    await db.syncQueue.where("seq").anyOf(seqs).modify({ status: "conflict" });
    await db.syncConflicts.put({ id: `${entity}:${recordId}`, entity, recordId, local, remote, createdAt: nowISO() });
  });
}

function isUntouchedGenerated(t: Transaction): boolean {
  return t.source === "recurring" && t.syncedRevision === null && t.revision === 1;
}

/** 以本機版本覆蓋雲端：以雲端 revision 為基準，revision 再 +1 後重新排入佇列 */
async function keepLocalInTx(db: FinanceDB, entity: SyncEntity, local: SyncableRecord, remote: SyncableRecord) {
  const next = {
    ...local,
    syncedRevision: remote.revision,
    revision: Math.max(local.revision, remote.revision) + 1,
    updatedAt: nowISO(),
  };
  await table(db, entity).put(next);
  await enqueue(db, entity, next);
}

export async function resolveConflict(db: FinanceDB, conflictId: string, keep: "local" | "remote") {
  await db.transaction("rw", [...SYNC_ENTITIES.map((e) => table(db, e)), db.syncQueue, db.syncConflicts], async () => {
    const c = await db.syncConflicts.get(conflictId);
    if (!c) return;
    const current = (await table(db, c.entity).get(c.recordId)) ?? c.local;
    await db.syncQueue.where("recordId").equals(c.recordId).filter((o) => o.entity === c.entity).delete();
    if (keep === "remote") await table(db, c.entity).put(c.remote);
    else await keepLocalInTx(db, c.entity, current, c.remote);
    await db.syncConflicts.delete(conflictId);
  });
}

// ------------------------------------------------------------------ pull

export async function pullChanges(db: FinanceDB, transport: SyncTransport): Promise<number> {
  let received = 0;
  for (const entity of SYNC_ENTITIES) {
    let cursor = Number((await db.meta.get(cursorKey(entity)))?.value ?? 0);
    for (;;) {
      const rows = await transport.pull(entity, cursor, PULL_PAGE);
      if (!rows.length) break;
      received += rows.length;
      const t = table(db, entity);
      await db.transaction("rw", [t, db.meta, db.syncConflicts], async () => {
        for (const row of rows) {
          const remote = fromRow(entity, row);
          const local = await t.get(remote.id);
          const inConflict = await db.syncConflicts.get(`${entity}:${remote.id}`);
          if (inConflict) {
            await db.syncConflicts.put({ ...inConflict, remote });
          } else if (!local || !hasPending(local)) {
            if (!local || local.revision !== remote.revision || local.syncedRevision !== remote.revision) await t.put(remote);
          }
          // 本機有尚未送出的修改：保留本機，下次 push 由伺服器判斷是否衝突
          cursor = Math.max(cursor, Number(row.server_seq ?? cursor));
        }
        await db.meta.put({ key: cursorKey(entity), value: cursor });
      });
      if (rows.length < PULL_PAGE) break;
    }
  }
  return received;
}

// ------------------------------------------------------------------ 首次同步：合併預設分類

/** 只有名稱不同、意義相同的預設分類（本機名稱 → 雲端舊版名稱） */
const NAME_ALIASES: Record<string, string[]> = {
  "expense:其他": ["其他支出"],
  "income:其他": ["其他收入"],
  "income:利息": ["利息收入"],
};

function matches(local: Category, remote: Category): boolean {
  if (local.kind !== remote.kind) return false;
  if (local.systemKey && remote.systemKey) return local.systemKey === remote.systemKey;
  if (local.name.trim() === remote.name.trim()) return true;
  return (NAME_ALIASES[`${local.kind}:${local.name}`] ?? []).includes(remote.name);
}

/**
 * 從未同步過的本機分類，若雲端已有對應分類，將本機引用改指向雲端分類，
 * 並移除本機那一筆（它從未上傳，不需要 Tombstone）。回傳合併數量。
 */
export async function mergeDuplicateCategories(db: FinanceDB): Promise<number> {
  let merged = 0;
  await db.transaction("rw", [db.categories, db.transactions, db.settings, db.syncQueue], async () => {
    const all = (await db.categories.toArray()).filter((c) => !c.deletedAt);
    const remote = all.filter((c) => c.syncedRevision !== null && !c.parentId);
    const localOnly = all.filter((c) => c.syncedRevision === null && !c.parentId);
    const remap = new Map<string, string>();
    const used = new Set<string>();
    for (const l of localOnly) {
      const r = remote.find((x) => !used.has(x.id) && matches(l, x));
      if (!r) continue;
      used.add(r.id);
      remap.set(l.id, r.id);
      if (l.systemKey && !r.systemKey) {
        const next = { ...r, systemKey: l.systemKey, revision: r.revision + 1, updatedAt: nowISO() };
        await db.categories.put(next);
        await enqueue(db, "categories", next);
      }
    }
    if (!remap.size) return;
    const to = (id: string | null) => (id && remap.get(id)) || id;

    for (const c of all) {
      if (c.parentId && remap.has(c.parentId)) {
        const next = { ...c, parentId: to(c.parentId), revision: c.revision + 1, updatedAt: nowISO() };
        await db.categories.put(next);
        await enqueue(db, "categories", next);
      }
    }
    const txs = await db.transactions.toArray();
    for (const t of txs) {
      if (!t.entries.some((e) => e.categoryId && remap.has(e.categoryId))) continue;
      const next: Transaction = {
        ...t,
        entries: t.entries.map((e) => ({ ...e, categoryId: to(e.categoryId) })),
        revision: t.revision + 1,
        updatedAt: nowISO(),
      };
      await db.transactions.put(next);
      await enqueue(db, "transactions", next);
    }
    const s = await db.settings.get("settings");
    if (s) {
      const last = Object.fromEntries(Object.entries(s.lastUsedCategoryId).map(([k, v]) => [k, to(v ?? null)]));
      await db.settings.put({
        ...s,
        defaultExpenseCategoryId: to(s.defaultExpenseCategoryId),
        defaultIncomeCategoryId: to(s.defaultIncomeCategoryId),
        lastUsedCategoryId: last,
      });
    }
    for (const id of remap.keys()) {
      await db.syncQueue.where("recordId").equals(id).delete();
      await db.categories.delete(id);
      merged++;
    }
  });
  return merged;
}

// ------------------------------------------------------------------ 主流程

export interface SyncReport extends PushSummary {
  received: number;
  merged: number;
  pendingConflicts: number;
}

export async function runSync(db: FinanceDB, transport: SyncTransport, now = Date.now()): Promise<SyncReport> {
  let merged = 0;
  let received = 0;
  const first = !(await db.meta.get(FIRST_SYNC_KEY));
  if (first) {
    received += await pullChanges(db, transport);
    merged = await mergeDuplicateCategories(db);
  }
  const push = await pushPending(db, transport, now);
  received += await pullChanges(db, transport);
  if (first) await db.meta.put({ key: FIRST_SYNC_KEY, value: nowISO() });
  await db.meta.put({ key: LAST_SYNC_KEY, value: new Date(now).toISOString() });
  return { ...push, received, merged, pendingConflicts: await db.syncConflicts.count() };
}

/** 待送出的資料筆數（同一筆資料多次修改只算一筆，不含衝突） */
export async function pendingRecordCount(db: FinanceDB): Promise<number> {
  const ops = await db.syncQueue.toArray();
  return new Set(ops.filter((o) => o.status !== "conflict").map((o) => `${o.entity}:${o.recordId}`)).size;
}

export type { SyncConflict };
