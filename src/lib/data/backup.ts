/**
 * 完整備份與還原（Phase 8）。
 * 備份檔：JSON，含 schemaVersion；包含還原所需的全部關聯資料（帳戶、分類、標籤、交易、投資、重複交易、分期、設定），
 * 可選擇包含照片附件（base64）。已刪除資料（Tombstone）也一併保存。
 *
 * 還原：
 * - 合併：只加入備份中有、目前沒有的資料（相同 id 保留目前版本；同名分類／標籤、同代號股票沿用目前那一筆）。
 * - 覆蓋：讓資料與備份完全相同。備份中沒有的資料「軟刪除」（可用安全備份復原），不實際清除任何資料。
 *   只在未開啟雲端同步時提供（使用者決定，2026-12-13）。
 * 兩種還原前都會先在本機保存一份「安全備份」，可下載或復原。
 */
import type {
  Attachment,
  Category,
  InvestmentTrade,
  SyncEntity,
  SyncableRecord,
  Transaction,
  UserSettings,
} from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { validateEntries } from "@/lib/finance/ledger";
import { SYNC_ENTITIES } from "@/lib/sync/mapping";
import { uuid } from "@/lib/utils/id";
import { localDate, localTime, nowISO } from "@/lib/utils/time";
import { inTransaction, mergeDataset, type Dataset, type MergeReport } from "./merge";

export const BACKUP_FORMAT = "pfm-backup";
/** 備份檔格式版本。欄位有不相容變更時加一，並在 parseBackup 加入舊版轉換 */
export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_LAST_KEY = "backup:last";
export const BACKUP_SAFETY_KEY = "backup:safety";
export const BACKUP_SNOOZE_KEY = "backup:snoozeUntil";
export const REMIND_DAYS = 30;

export interface BackupPhoto extends Omit<Attachment, "blob"> {
  data: string; // base64
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  app: { name: string; dbVersion: number };
  includesPhotos: boolean;
  data: Record<SyncEntity, SyncableRecord[]> & { settings: UserSettings[] };
  photos: BackupPhoto[];
}

export const ENTITY_LABEL: Record<SyncEntity | "attachments", string> = {
  accounts: "帳戶",
  categories: "分類",
  tags: "標籤",
  transactions: "交易",
  investmentAssets: "投資標的",
  investmentTrades: "投資交易",
  recurringRules: "重複交易",
  installmentPlans: "分期付款",
  attachments: "照片",
};

// ------------------------------------------------------------------ base64

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ------------------------------------------------------------------ 建立備份

export async function createBackup(db: FinanceDB, opts: { photos?: boolean } = {}): Promise<BackupFile> {
  const data = {} as BackupFile["data"];
  for (const e of SYNC_ENTITIES) data[e] = await db.table<SyncableRecord, string>(e).toArray();
  data.settings = await db.settings.toArray();
  const photos: BackupPhoto[] = [];
  if (opts.photos) {
    for (const a of await db.attachments.toArray()) {
      const { blob, ...rest } = a;
      photos.push({ ...rest, data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
    }
  }
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: nowISO(),
    app: { name: "Personal Finance Manager", dbVersion: db.verno },
    includesPhotos: Boolean(opts.photos),
    data,
    photos,
  };
}

export const backupFileName = (prefix = "pfm-backup", now = new Date()) =>
  `${prefix}-${localDate(now).replaceAll("-", "")}-${localTime(now).replace(":", "")}.json`;

export const backupBlob = (file: BackupFile) => new Blob([JSON.stringify(file)], { type: "application/json" });

/** 使用者匯出備份後呼叫：記錄最後備份時間（備份提醒用） */
export async function markBackedUp(db: FinanceDB, at = nowISO()) {
  await db.meta.put({ key: BACKUP_LAST_KEY, value: { at } });
}

// ------------------------------------------------------------------ 讀取與驗證

export interface ParsedBackup {
  file: BackupFile | null;
  errors: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const MAX_ERRORS = 20;

export function parseBackup(text: string): ParsedBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { file: null, errors: ["檔案不是有效的 JSON，可能已損毀或不是本 App 的備份檔"] };
  }
  if (!isObj(raw) || raw.format !== BACKUP_FORMAT) {
    return { file: null, errors: ["這不是本 App 的備份檔（缺少備份格式標記）"] };
  }
  const ver = Number(raw.schemaVersion);
  if (!Number.isInteger(ver) || ver < 1) return { file: null, errors: ["備份檔的格式版本不正確"] };
  if (ver > BACKUP_SCHEMA_VERSION) {
    return { file: null, errors: [`這個備份來自較新版本的 App（格式 ${ver}），請先更新 App 再還原`] };
  }
  if (!isObj(raw.data)) return { file: null, errors: ["備份檔缺少資料內容"] };

  const errors: string[] = [];
  const push = (m: string) => errors.length < MAX_ERRORS && errors.push(m);
  const data = {} as BackupFile["data"];
  for (const e of SYNC_ENTITIES) {
    const list = raw.data[e] ?? [];
    if (!Array.isArray(list)) {
      push(`${ENTITY_LABEL[e]}資料格式錯誤`);
      data[e] = [];
      continue;
    }
    const ok: SyncableRecord[] = [];
    list.forEach((r, i) => {
      if (!isObj(r) || typeof r.id !== "string" || !r.id) return push(`${ENTITY_LABEL[e]}第 ${i + 1} 筆缺少 id`);
      if (typeof r.revision !== "number") return push(`${ENTITY_LABEL[e]}第 ${i + 1} 筆缺少版本號`);
      ok.push({ deletedAt: null, syncedRevision: null, ...r } as unknown as SyncableRecord);
    });
    data[e] = ok;
  }
  data.settings = Array.isArray(raw.data.settings) ? (raw.data.settings.filter(isObj) as unknown as UserSettings[]) : [];

  // 關聯與分錄檢查（只檢查未刪除的資料）
  const ids = (e: SyncEntity) => new Set(data[e].map((r) => r.id));
  const accountIds = ids("accounts");
  const categoryIds = ids("categories");
  const assetIds = ids("investmentAssets");
  for (const t of data.transactions as Transaction[]) {
    if (t.deletedAt) continue;
    const label = `交易「${t.title || t.kind}」（${t.occurredDate ?? "無日期"}）`;
    if (!Array.isArray(t.entries)) {
      push(`${label}缺少分錄`);
      continue;
    }
    try {
      validateEntries(t.kind, t.entries);
    } catch (err) {
      push(`${label}：${err instanceof Error ? err.message : "分錄錯誤"}`);
      continue;
    }
    for (const en of t.entries) {
      if (en.accountId && !accountIds.has(en.accountId)) push(`${label}使用的帳戶不在備份中`);
      if (en.categoryId && !categoryIds.has(en.categoryId)) push(`${label}使用的分類不在備份中`);
    }
  }
  for (const tr of data.investmentTrades as InvestmentTrade[]) {
    if (!tr.deletedAt && !assetIds.has(tr.assetId)) push(`投資交易（${tr.tradeDate}）的標的不在備份中`);
  }
  for (const c of data.categories as Category[]) {
    if (!c.deletedAt && c.parentId && !categoryIds.has(c.parentId)) push(`分類「${c.name}」的上層分類不在備份中`);
  }

  const photos: BackupPhoto[] = Array.isArray(raw.photos)
    ? (raw.photos.filter((p) => isObj(p) && typeof p.id === "string" && typeof p.data === "string") as unknown as BackupPhoto[])
    : [];

  if (errors.length) return { file: null, errors };
  return {
    file: {
      format: BACKUP_FORMAT,
      schemaVersion: ver,
      exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
      app: isObj(raw.app) ? (raw.app as BackupFile["app"]) : { name: "", dbVersion: 0 },
      includesPhotos: photos.length > 0,
      data,
      photos,
    },
    errors: [],
  };
}

export interface BackupSummary {
  exportedAt: string;
  counts: Partial<Record<SyncEntity | "attachments", number>>;
  firstDate: string | null;
  lastDate: string | null;
}

export function summarizeBackup(file: BackupFile): BackupSummary {
  const counts: BackupSummary["counts"] = {};
  for (const e of SYNC_ENTITIES) counts[e] = file.data[e].filter((r) => !r.deletedAt).length;
  counts.attachments = file.photos.length;
  const dates = (file.data.transactions as Transaction[])
    .filter((t) => !t.deletedAt && t.occurredDate)
    .map((t) => t.occurredDate)
    .sort();
  return { exportedAt: file.exportedAt, counts, firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null };
}

function photosToAttachments(photos: BackupPhoto[]): Attachment[] {
  return photos.map(({ data, ...rest }) => ({ ...rest, blob: new Blob([base64ToBytes(data)], { type: rest.mime }) }));
}

// ------------------------------------------------------------------ 還原

export interface OverwriteReport {
  added: number;
  updated: number;
  deleted: number;
  unchanged: number;
  photos: number;
}

export type RestoreMode = "merge" | "overwrite";
export type RestoreReport = { mode: "merge"; merge: MergeReport } | { mode: "overwrite"; overwrite: OverwriteReport };

const SYNC_FIELDS = new Set(["revision", "syncedRevision", "updatedAt"]);
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .filter((k) => !SYNC_FIELDS.has(k) && v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

async function overwriteWith(db: FinanceDB, file: BackupFile, dryRun: boolean): Promise<OverwriteReport> {
  const report: OverwriteReport = { added: 0, updated: 0, deleted: 0, unchanged: 0, photos: 0 };
  const tables = SYNC_ENTITIES.map((e) => db.table<SyncableRecord, string>(e));
  await inTransaction(db, dryRun, [...tables, db.syncQueue, db.attachments, db.settings], async () => {
    const now = nowISO();
    const enqueue = (entity: SyncEntity, r: SyncableRecord) =>
      db.syncQueue.add({
        opId: uuid(),
        entity,
        recordId: r.id,
        op: r.deletedAt ? "delete" : "upsert",
        revision: r.revision,
        createdAt: now,
        attempts: 0,
        lastError: null,
        status: "pending",
      });
    for (const entity of SYNC_ENTITIES) {
      const table = db.table<SyncableRecord, string>(entity);
      const local = new Map((await table.toArray()).map((r) => [r.id, r]));
      const incoming = file.data[entity];
      const keep = new Set(incoming.map((r) => r.id));
      for (const l of local.values()) {
        if (keep.has(l.id) || l.deletedAt) continue;
        const next = { ...l, deletedAt: now, updatedAt: now, revision: l.revision + 1 };
        await table.put(next);
        await enqueue(entity, next);
        report.deleted++;
      }
      for (const b of incoming) {
        const l = local.get(b.id);
        if (l && stable(l) === stable(b)) {
          report.unchanged++;
          continue;
        }
        const next: SyncableRecord = l
          ? { ...b, revision: Math.max(l.revision, b.revision) + 1, syncedRevision: l.syncedRevision, updatedAt: now }
          : { ...b, syncedRevision: null };
        await table.put(next);
        await enqueue(entity, next);
        if (l) report.updated++;
        else report.added++;
      }
    }
    const s = file.data.settings.find((x) => x.id === "settings");
    if (s) {
      const cur = await db.settings.get("settings");
      await db.settings.put({ ...s, cloudSyncEnabled: cur?.cloudSyncEnabled ?? false, updatedAt: now });
    }
    for (const a of photosToAttachments(file.photos)) {
      if (await db.attachments.get(a.id)) continue;
      if (!(await db.transactions.get(a.transactionId))) continue;
      await db.attachments.add(a);
      report.photos++;
    }
  });
  return report;
}

function datasetOf(file: BackupFile): Dataset {
  const d: Dataset = {};
  for (const e of SYNC_ENTITIES) d[e] = file.data[e];
  d.attachments = photosToAttachments(file.photos);
  return d;
}

/** 預覽還原結果（實際跑一次後回復，資料庫不變） */
export async function previewRestore(db: FinanceDB, file: BackupFile, mode: RestoreMode): Promise<RestoreReport> {
  if (mode === "merge") {
    return { mode, merge: await mergeDataset(db, datasetOf(file), { skipDeleted: true, matchTags: true, matchAssets: true, dryRun: true }) };
  }
  return { mode, overwrite: await overwriteWith(db, file, true) };
}

/** 還原。會先保存安全備份（含照片）；覆蓋在雲端同步開啟時不允許 */
export async function restoreBackup(db: FinanceDB, file: BackupFile, mode: RestoreMode): Promise<RestoreReport> {
  const settings = await db.settings.get("settings");
  if (mode === "overwrite" && settings?.cloudSyncEnabled) {
    throw new Error("雲端同步開啟時只能用「合併」還原");
  }
  await saveSafetyBackup(db);
  if (mode === "merge") {
    return { mode, merge: await mergeDataset(db, datasetOf(file), { skipDeleted: true, matchTags: true, matchAssets: true }) };
  }
  return { mode, overwrite: await overwriteWith(db, file, false) };
}

export async function saveSafetyBackup(db: FinanceDB) {
  const backup = await createBackup(db, { photos: true });
  await db.meta.put({ key: BACKUP_SAFETY_KEY, value: backup });
  return backup;
}

export async function getSafetyBackup(db: FinanceDB): Promise<BackupFile | null> {
  return ((await db.meta.get(BACKUP_SAFETY_KEY))?.value as BackupFile | undefined) ?? null;
}

/** 復原到還原前（覆蓋為安全備份的內容；只在未開啟同步時提供） */
export async function undoRestore(db: FinanceDB): Promise<OverwriteReport> {
  const safety = await getSafetyBackup(db);
  if (!safety) throw new Error("找不到還原前的安全備份");
  const settings = await db.settings.get("settings");
  if (settings?.cloudSyncEnabled) throw new Error("雲端同步開啟時無法復原，請下載安全備份保存");
  return overwriteWith(db, safety, false);
}

// ------------------------------------------------------------------ 備份提醒

/** 純本機模式（未開啟雲端同步）超過 30 天沒有備份時提醒 */
export async function backupReminderDue(db: FinanceDB, now = new Date()): Promise<boolean> {
  const settings = await db.settings.get("settings");
  if (settings?.cloudSyncEnabled) return false;
  const snooze = (await db.meta.get(BACKUP_SNOOZE_KEY))?.value as string | undefined;
  if (snooze && new Date(snooze) > now) return false;
  const last = ((await db.meta.get(BACKUP_LAST_KEY))?.value as { at: string } | undefined)?.at;
  let since = last;
  if (!since) {
    const first = await db.transactions.orderBy("createdAt").filter((t) => !t.deletedAt).first();
    since = first?.createdAt;
  }
  if (!since) return false;
  return now.getTime() - new Date(since).getTime() >= REMIND_DAYS * 86_400_000;
}

export async function snoozeBackupReminder(db: FinanceDB, days = 7, now = new Date()) {
  await db.meta.put({ key: BACKUP_SNOOZE_KEY, value: new Date(now.getTime() + days * 86_400_000).toISOString() });
}

export async function lastBackupAt(db: FinanceDB): Promise<string | null> {
  return ((await db.meta.get(BACKUP_LAST_KEY))?.value as { at: string } | undefined)?.at ?? null;
}

