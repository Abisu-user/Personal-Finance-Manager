/**
 * 本機資料庫（IndexedDB / Dexie）。這是主要資料來源，不是快取。
 *
 * - 每個使用者一個獨立資料庫：未登入為 "pfm-local"，登入後為 "pfm-user-<uid>"，
 *   確保切換帳號時不會讀到上一個帳號的資料。
 * - 結構變更只能「新增版本」（db.version(n+1)），不得修改舊版本定義，
 *   也不得在升級時刪除財務資料。
 * - Service Worker 更新、清除網站快取都不會碰到這裡的資料。
 */
import Dexie, { type EntityTable } from "dexie";
import type {
  Account,
  Category,
  FxRate,
  InvestmentAsset,
  InvestmentTrade,
  PriceQuote,
  SyncConflict,
  SyncOperation,
  Tag,
  Transaction,
  UserSettings,
  Attachment,
  InstallmentPlan,
  RecurringRule,
} from "@/lib/domain/types";

export interface MetaRow {
  key: string;
  value: unknown;
}

export class FinanceDB extends Dexie {
  accounts!: EntityTable<Account, "id">;
  categories!: EntityTable<Category, "id">;
  tags!: EntityTable<Tag, "id">;
  transactions!: EntityTable<Transaction, "id">;
  investmentAssets!: EntityTable<InvestmentAsset, "id">;
  investmentTrades!: EntityTable<InvestmentTrade, "id">;
  priceQuotes!: EntityTable<PriceQuote, "id">;
  fxRates!: EntityTable<FxRate, "id">;
  settings!: EntityTable<UserSettings, "id">;
  syncQueue!: EntityTable<SyncOperation, "seq">;
  meta!: EntityTable<MetaRow, "key">;
  syncConflicts!: EntityTable<SyncConflict, "id">;
  recurringRules!: EntityTable<RecurringRule, "id">;
  installmentPlans!: EntityTable<InstallmentPlan, "id">;
  attachments!: EntityTable<Attachment, "id">;

  constructor(name: string) {
    super(name);
    // 版本 1：Phase 1 初始結構
    this.version(1).stores({
      accounts: "id, type, sortOrder, updatedAt, deletedAt",
      categories: "id, kind, parentId, sortOrder, updatedAt, systemKey",
      tags: "id, name, updatedAt",
      transactions:
        "id, kind, occurredDate, occurredAt, updatedAt, deletedAt, *tagIds, &externalId, investmentTradeId, createdAt",
      investmentAssets: "id, symbol, assetClass, updatedAt",
      investmentTrades: "id, assetId, tradeDate, [assetId+tradeDate], updatedAt",
      priceQuotes: "id, assetId, date, [assetId+date]",
      fxRates: "id, date, [base+quote+date]",
      settings: "id",
      syncQueue: "++seq, &opId, entity, recordId, status",
      meta: "key",
    });
    // 版本 2：Phase 3 同步衝突（只新增資料表，既有資料不變）
    this.version(2).stores({
      syncConflicts: "id, entity, recordId, createdAt",
    });
    // 版本 3：Phase 4 重複交易、分期、附件（附件只存本機）；交易加上關聯索引。既有資料不變。
    this.version(3).stores({
      transactions:
        "id, kind, occurredDate, occurredAt, updatedAt, deletedAt, *tagIds, &externalId, investmentTradeId, createdAt, recurringRuleId, installmentPlanId, refundOfId",
      recurringRules: "id, updatedAt, deletedAt",
      installmentPlans: "id, status, updatedAt, deletedAt",
      attachments: "id, transactionId, createdAt",
    });
  }
}

export const GUEST_DB_NAME = "pfm-local";

export function dbNameForUser(userId: string | null): string {
  return userId ? `pfm-user-${userId}` : GUEST_DB_NAME;
}

/** 本機資料庫是否存在（不會建立新資料庫） */
export async function databaseExists(name: string): Promise<boolean> {
  return Dexie.exists(name);
}

let current: FinanceDB | null = null;

export function getDB(userId: string | null = null): FinanceDB {
  const name = dbNameForUser(userId);
  if (current && current.name === name) return current;
  current?.close();
  current = new FinanceDB(name);
  return current;
}

/** 向瀏覽器申請持久化儲存，降低被系統自動清除的機率（不保證） */
export async function requestPersistentStorage(): Promise<boolean | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return null;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}
