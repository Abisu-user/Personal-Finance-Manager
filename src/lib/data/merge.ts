/**
 * 把一份資料（訪客資料庫或備份檔）合併進目前的資料庫。
 * - 已存在的同一筆（相同 id）保留本機版本，不覆蓋。
 * - 「看起來是同一個」的資料沿用本機那一筆並改寫引用：
 *   預設分類（systemKey）或同名分類（同收支、同層級；子分類需在對應的父分類下）、同名標籤、同代號股票。
 * - 新加入的資料標記為「從未同步」並排入同步佇列（開啟雲端同步時上傳）。
 * - 全部在一個資料庫交易內完成：任何一筆失敗就整批不寫入。
 */
import type {
  Attachment,
  Category,
  InstallmentPlan,
  InvestmentAsset,
  InvestmentTrade,
  RecurringRule,
  SyncEntity,
  SyncableRecord,
  Tag,
  Transaction,
} from "@/lib/domain/types";
import type { Table } from "dexie";
import type { FinanceDB } from "@/lib/db/local-db";
import { SYNC_ENTITIES } from "@/lib/sync/mapping";
import { uuid } from "@/lib/utils/id";
import { nowISO } from "@/lib/utils/time";

export type Dataset = Partial<Record<SyncEntity, SyncableRecord[]>> & { attachments?: Attachment[] };

export interface MergeReport {
  added: Partial<Record<SyncEntity | "attachments", number>>;
  /** 相同 id 已存在，保留本機 */
  existing: number;
  /** 沿用本機同名／同代號資料 */
  matched: number;
  /** 已刪除的資料（備份合併時略過） */
  skippedDeleted: number;
  total: number;
}

const sameTopCategory = (a: Category, b: Category) =>
  a.kind === b.kind && (a.systemKey && b.systemKey ? a.systemKey === b.systemKey : a.name === b.name) && !a.parentId && !b.parentId;

const norm = (s: string) => s.trim().toLowerCase();

export async function mergeDataset(
  target: FinanceDB,
  data: Dataset,
  opts: { skipDeleted?: boolean; matchTags?: boolean; matchAssets?: boolean; dryRun?: boolean } = {},
): Promise<MergeReport> {
  const report: MergeReport = { added: {}, existing: 0, matched: 0, skippedDeleted: 0, total: 0 };
  const tables = SYNC_ENTITIES.map((e) => target.table<SyncableRecord, string>(e));
  await inTransaction(target, opts.dryRun, [...tables, target.syncQueue, target.attachments], async () => {
    const remap = new Map<string, string>();
    const to = (id: string | null | undefined) => (id ? (remap.get(id) ?? id) : (id ?? null));

    // 分類：先比對上層，再比對子分類
    const localCats = (await target.categories.toArray()).filter((c) => !c.deletedAt);
    const srcCats = (data.categories ?? []) as Category[];
    for (const c of srcCats) {
      if (c.parentId || c.deletedAt || localCats.some((x) => x.id === c.id)) continue;
      const m = localCats.find((x) => sameTopCategory(c, x));
      if (m) remap.set(c.id, m.id);
    }
    for (const c of srcCats) {
      if (!c.parentId || c.deletedAt || localCats.some((x) => x.id === c.id)) continue;
      const parent = to(c.parentId);
      const m = localCats.find((x) => x.parentId === parent && x.kind === c.kind && x.name === c.name);
      if (m) remap.set(c.id, m.id);
    }
    if (opts.matchTags) {
      const localTags = (await target.tags.toArray()).filter((t) => !t.deletedAt);
      for (const t of (data.tags ?? []) as Tag[]) {
        if (t.deletedAt || localTags.some((x) => x.id === t.id)) continue;
        const m = localTags.find((x) => norm(x.name) === norm(t.name));
        if (m) remap.set(t.id, m.id);
      }
    }
    if (opts.matchAssets) {
      const localAssets = (await target.investmentAssets.toArray()).filter((a) => !a.deletedAt);
      for (const a of (data.investmentAssets ?? []) as InvestmentAsset[]) {
        if (a.deletedAt || localAssets.some((x) => x.id === a.id)) continue;
        const m = localAssets.find((x) => x.symbol === a.symbol && x.market === a.market);
        if (m) remap.set(a.id, m.id);
      }
    }

    const now = nowISO();
    for (const entity of SYNC_ENTITIES) {
      for (const rec of data[entity] ?? []) {
        report.total++;
        if (remap.has(rec.id)) {
          report.matched++;
          continue;
        }
        if (await target.table(entity).get(rec.id)) {
          report.existing++;
          continue;
        }
        if (opts.skipDeleted && rec.deletedAt) {
          report.skippedDeleted++;
          continue;
        }
        let next: SyncableRecord = { ...rec, syncedRevision: null };
        if (entity === "categories") next = { ...next, parentId: to((rec as Category).parentId) } as Category;
        if (entity === "transactions") {
          const t = rec as Transaction;
          next = {
            ...next,
            entries: t.entries.map((x) => ({ ...x, categoryId: to(x.categoryId) })),
            tagIds: (t.tagIds ?? []).map((id) => to(id)!),
          } as Transaction;
        }
        if (entity === "recurringRules") {
          const r = rec as RecurringRule;
          next = { ...next, categoryId: to(r.categoryId), assetId: to(r.assetId ?? null) } as RecurringRule;
        }
        if (entity === "installmentPlans") next = { ...next, categoryId: to((rec as InstallmentPlan).categoryId) } as InstallmentPlan;
        if (entity === "investmentTrades") next = { ...next, assetId: to((rec as InvestmentTrade).assetId) } as InvestmentTrade;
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
        report.added[entity] = (report.added[entity] ?? 0) + 1;
      }
    }

    // 照片附件（只存本機，不同步）：對應的交易存在才加入
    for (const a of data.attachments ?? []) {
      if (await target.attachments.get(a.id)) continue;
      if (!(await target.transactions.get(a.transactionId))) continue;
      await target.attachments.add(a);
      report.added.attachments = (report.added.attachments ?? 0) + 1;
    }
  });
  return report;
}

/** 預覽用：在交易內實際跑一次，最後丟出例外讓資料庫回復原狀 */
class DryRunAbort extends Error {}

export async function inTransaction(
  db: FinanceDB,
  dryRun: boolean | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tables: Table<any, any>[],
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await db.transaction("rw", tables, async () => {
      await fn();
      if (dryRun) throw new DryRunAbort("dry run");
    });
  } catch (e) {
    if (!(e instanceof DryRunAbort)) throw e;
  }
}

export const addedCount = (r: MergeReport) => Object.values(r.added).reduce((s, n) => s + (n ?? 0), 0);
