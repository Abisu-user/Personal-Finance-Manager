/**
 * 財務領域模型（本機與雲端共用）。
 *
 * 金額一律以「十進位字串」儲存（例如 "120"、"-15.5"、"0.123456"），
 * 計算時透過 Decimal.js 處理，避免 JavaScript 浮點誤差。
 * 對應 PostgreSQL 的 NUMERIC 欄位。
 */

export type DecimalString = string;
export type ISODate = string; // YYYY-MM-DD
export type ISODateTime = string; // ISO 8601 with offset
export type CurrencyCode = string; // ISO 4217，例如 TWD、USD

/** 所有可同步資料共用的欄位 */
export interface SyncableRecord {
  id: string; // UUID v4
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** 每次本機修改 +1，用於衝突偵測（不依賴裝置時鐘） */
  revision: number;
  /** 最後一次與雲端一致時的 revision；null 表示從未同步 */
  syncedRevision: number | null;
  /** Tombstone：軟刪除時間，null 表示有效 */
  deletedAt: ISODateTime | null;
}

// ---------------------------------------------------------------- 帳戶

export type AccountType =
  | "cash"
  | "bank"
  | "credit_card"
  | "e_wallet"
  | "stored_value"
  | "brokerage"
  | "foreign_currency"
  | "other_asset"
  | "other_liability";

export const LIABILITY_ACCOUNT_TYPES: ReadonlySet<AccountType> = new Set([
  "credit_card",
  "other_liability",
]);

export interface Account extends SyncableRecord {
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  /**
   * 初始餘額，以「帳戶本身的正負號」記錄：
   * 資產帳戶正數＝擁有的錢；負債帳戶正數＝欠款金額。
   */
  openingBalance: DecimalString;
  openingDate: ISODate;
  icon: string;
  color: string;
  note: string;
  sortOrder: number;
  includeInNetWorth: boolean;
  isActive: boolean;
  isArchived: boolean;
  hiddenOnDashboard: boolean;
  /** 信用卡專用設定 */
  creditCard?: {
    issuer: string;
    creditLimit: DecimalString;
    statementDay: number; // 1-31
    dueDay: number; // 1-31
  };
}

// ---------------------------------------------------------------- 分類與標籤

export type CategoryKind = "income" | "expense";

export interface Category extends SyncableRecord {
  kind: CategoryKind;
  name: string;
  parentId: string | null;
  icon: string;
  color: string;
  sortOrder: number;
  isHidden: boolean;
  isArchived: boolean;
  /** 系統保留分類（例如「手續費」「股息」），可改名但不可封存 */
  systemKey: string | null;
}

export interface Tag extends SyncableRecord {
  name: string;
  color: string;
  isArchived: boolean;
}

// ---------------------------------------------------------------- 交易（統一交易＋資金流模型）

export type TransactionKind =
  | "income"
  | "expense"
  | "transfer"
  | "balance_adjustment"
  | "card_payment"
  | "refund"
  | "investment_buy"
  | "investment_sell"
  | "dividend"
  | "fx_exchange";

/**
 * 資金流明細（posting）。
 * - role = "account"：影響帳戶餘額。amount 以「資產增加為正」記錄。
 *   對負債帳戶（信用卡）而言，amount 為負代表欠款增加。
 * - role = "income" / "expense"：計入收支統計（amount 為正數）。
 *   一律附 categoryId。
 *
 * 規則：同一幣別下，account 分錄總和 = income 總和 − expense 總和 + 資產轉換。
 * 轉帳、繳卡費、買賣股票本金不會產生 income/expense 分錄。
 */
export type EntryRole = "account" | "income" | "expense";

export interface TransactionEntry {
  role: EntryRole;
  accountId: string | null;
  categoryId: string | null;
  amount: DecimalString;
  currency: CurrencyCode;
  /** 以主要貨幣（TWD）計價的金額，依交易當下匯率換算後固定保存 */
  baseAmount: DecimalString;
}

export interface Transaction extends SyncableRecord {
  kind: TransactionKind;
  title: string;
  /** 發生時間（含時區偏移） */
  occurredAt: ISODateTime;
  /** 方便索引與分組：當地日期 YYYY-MM-DD */
  occurredDate: ISODate;
  entries: TransactionEntry[];
  /** 跨幣別時記錄實際成交匯率（1 單位來源幣 = rate 單位目標幣） */
  fxRate: DecimalString | null;
  note: string;
  tagIds: string[];
  /** 關聯的投資交易（買入、賣出、股息） */
  investmentTradeId: string | null;
  /** 關聯的重複交易規則或分期計畫 */
  recurringRuleId: string | null;
  installmentPlanId: string | null;
  /** 退款時指向原交易 */
  refundOfId: string | null;
  /** 防重複提交（捷徑 API、匯入） */
  externalId: string | null;
  source: "app" | "shortcut" | "import" | "recurring";
}

// ---------------------------------------------------------------- 重複交易與分期（Phase 4）

export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";

/**
 * 重複交易規則。每一次（occurrence）的日期由 startDate 依頻率推算：
 * 每月／每年以 startDate 的「日」為準，該月沒有這一天時取月底（不會因此漂移）。
 */
export interface RecurringRule extends SyncableRecord {
  title: string;
  /** investment_buy：定期定額買入（每次需確認實際成交股數與價格） */
  kind: "income" | "expense" | "transfer" | "investment_buy";
  /** 每次金額；定期定額為每期投入金額（含手續費） */
  amount: DecimalString;
  accountId: string;
  /** 轉帳的轉入帳戶 */
  toAccountId: string | null;
  categoryId: string | null;
  startDate: ISODate;
  endDate: ISODate | null;
  frequency: RecurrenceFrequency;
  /** 每 N 個單位一次（自訂週期），至少 1 */
  interval: number;
  /** true：到期自動記帳；false：到期後等待確認 */
  autoCreate: boolean;
  isPaused: boolean;
  /** 已處理（已記帳或略過）到哪一次的日期；null＝尚未處理任何一次 */
  lastHandledDate: ISODate | null;
  note: string;
  tagIds: string[];
  /** 定期定額買入的投資資產 */
  assetId: string | null;
}

/**
 * 分期付款計畫。每期依 firstDate 每月一次自動記一筆支出（信用卡＝出帳增加欠款）。
 * 總額不在購買當下計入支出，避免重複計算。
 */
export interface InstallmentPlan extends SyncableRecord {
  title: string;
  /** 原始金額（本金） */
  totalAmount: DecimalString;
  periods: number;
  /** 分期手續費總額（計為「手續費」支出，平均分攤，尾差放最後一期） */
  fee: DecimalString;
  firstDate: ISODate;
  accountId: string;
  categoryId: string;
  /** 已產生（已記帳）到第幾期 */
  generatedPeriods: number;
  status: "active" | "completed" | "cancelled";
  note: string;
}

/** 交易附件（照片）。只存在這台裝置，不同步。 */
export interface Attachment {
  id: string;
  transactionId: string;
  blob: Blob;
  mime: string;
  size: number;
  width: number;
  height: number;
  createdAt: ISODateTime;
}

// ---------------------------------------------------------------- 投資

export type AssetClass = "stock" | "etf" | "bond" | "fund" | "currency";
export type Market = "TW" | "TWO" | "US" | "OTHER";

export interface InvestmentAsset extends SyncableRecord {
  assetClass: AssetClass;
  symbol: string;
  name: string;
  market: Market;
  exchange: string;
  currency: CurrencyCode;
  /** 價格精度與數量精度（小數位數） */
  priceScale: number;
  quantityScale: number;
  isArchived: boolean;
  /** 手動輸入的最新價格與日期（自動收盤價另存於本機 priceQuotes） */
  manualPrice: DecimalString | null;
  manualPriceDate: ISODate | null;
  /** 債券專用 */
  bond?: {
    issuer: string;
    faceValue: DecimalString;
    couponRate: DecimalString; // 例如 "0.045"
    maturityDate: ISODate;
    couponFrequency: 1 | 2 | 4 | 12;
  };
}

export type TradeType =
  | "buy"
  | "sell"
  | "dividend"
  | "interest"
  | "split"
  | "stock_dividend"
  | "return_of_capital";

export interface InvestmentTrade extends SyncableRecord {
  assetId: string;
  type: TradeType;
  tradeDate: ISODate;
  /** 用於同日排序 */
  tradeTime: string; // HH:mm:ss
  quantity: DecimalString; // 買賣股數；股票股利為配股數
  price: DecimalString; // 成交價格（資產幣別）
  fee: DecimalString;
  tax: DecimalString;
  /** 股息／利息：配發總額（稅前） */
  grossAmount: DecimalString;
  /** 分割比例：新股數 / 舊股數，例如 1 拆 4 = "4" */
  splitRatio: DecimalString | null;
  /** 現金帳戶（付款或入帳） */
  cashAccountId: string | null;
  /** 對應的一般交易（同一經濟事件只會有一筆） */
  transactionId: string | null;
  note: string;
}

export interface PriceQuote {
  id: string; // `${assetId}:${date}`
  assetId: string;
  date: ISODate;
  price: DecimalString;
  source: string;
  fetchedAt: ISODateTime;
  isManual: boolean;
}

export interface FxRate {
  id: string; // `${base}${quote}:${date}`
  base: CurrencyCode;
  quote: CurrencyCode;
  date: ISODate;
  rate: DecimalString;
  source: string;
  fetchedAt: ISODateTime;
}

// ---------------------------------------------------------------- 設定與同步

export type ThemePreference = "light" | "dark" | "system";

export interface UserSettings {
  id: "settings";
  baseCurrency: CurrencyCode;
  timezone: string;
  theme: ThemePreference;
  /** 台灣習慣紅漲綠跌 */
  gainColor: "red" | "green";
  defaultAccountId: string | null;
  defaultExpenseCategoryId: string | null;
  defaultIncomeCategoryId: string | null;
  lastUsedAccountId: string | null;
  lastUsedCategoryId: Partial<Record<CategoryKind, string>>;
  weekStartsOn: 0 | 1;
  monthStartDay: number;
  cloudSyncEnabled: boolean;
  /** 台股券商手續費設定（只存在這台裝置） */
  broker?: BrokerFeeSettings;
  updatedAt: ISODateTime;
}

export interface BrokerFeeSettings {
  /** 手續費折扣，例如 2.8 折 = "0.28"；無折扣 = "1" */
  discount: DecimalString;
  /** 整股最低手續費（元） */
  minFee: DecimalString;
  /** 零股最低手續費（元） */
  oddLotMinFee: DecimalString;
}

export type SyncEntity =
  | "accounts"
  | "categories"
  | "tags"
  | "transactions"
  | "investmentAssets"
  | "investmentTrades"
  | "recurringRules"
  | "installmentPlans";

export interface SyncOperation {
  seq?: number; // Dexie auto-increment
  opId: string; // UUID，同時作為雲端 idempotency key
  entity: SyncEntity;
  recordId: string;
  op: "upsert" | "delete";
  revision: number;
  createdAt: ISODateTime;
  attempts: number;
  lastError: string | null;
  status: "pending" | "failed" | "conflict";
  /** 失敗後的下次重試時間（指數退避） */
  nextAttemptAt?: ISODateTime;
}

/** 同步衝突：本機與雲端都修改了同一筆資料，等待使用者選擇 */
export interface SyncConflict {
  id: string; // `${entity}:${recordId}`
  entity: SyncEntity;
  recordId: string;
  local: SyncableRecord;
  remote: SyncableRecord;
  createdAt: ISODateTime;
}
