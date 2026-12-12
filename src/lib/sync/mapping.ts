/**
 * 本機資料（camelCase）與雲端資料列（snake_case）互轉。純函式。
 * - 數值一律以字串傳輸（伺服器 sync_numbers_as_text），避免浮點誤差。
 * - user_id 由伺服器依登入身分填入，前端不送。
 * - server_seq 只用於拉取游標，不存入本機資料。
 */
import type {
  Account,
  AccountType,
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
import { dec, toStr } from "@/lib/money/decimal";
import { toTaipeiISO } from "@/lib/utils/time";

export type Row = Record<string, unknown>;

export const SYNC_ENTITIES: SyncEntity[] = [
  "accounts",
  "categories",
  "tags",
  "transactions",
  "investmentAssets",
  "investmentTrades",
  "recurringRules",
  "installmentPlans",
];

const str = (v: unknown, fallback = ""): string => (v === null || v === undefined ? fallback : String(v));
const num = (v: unknown, fallback = 0): number => (v === null || v === undefined || v === "" ? fallback : Number(v));
const bool = (v: unknown, fallback = false): boolean => (v === null || v === undefined ? fallback : v === true || v === "true");
/** 去掉伺服器 numeric 的多餘小數 0（"30000.00000000" → "30000"） */
const decStr = (v: unknown, fallback = "0"): string => (v === null || v === undefined || v === "" ? fallback : toStr(dec(String(v))));
const decOrNull = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : toStr(dec(String(v))));
const iso = (v: unknown): string => (v ? new Date(String(v)).toISOString() : new Date(0).toISOString());
const isoOrNull = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);

function baseToRow(r: SyncableRecord): Row {
  return { id: r.id, created_at: r.createdAt, updated_at: r.updatedAt, revision: r.revision, deleted_at: r.deletedAt };
}

/** 從雲端列建立本機共用欄位。syncedRevision = revision（剛從雲端取得即為一致） */
function baseFromRow(row: Row): SyncableRecord {
  const revision = num(row.revision, 1);
  return {
    id: str(row.id),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    revision,
    syncedRevision: revision,
    deletedAt: isoOrNull(row.deleted_at),
  };
}

/** 舊版雲端帳戶類型對應 */
const LEGACY_ACCOUNT_TYPE: Record<string, AccountType> = { digital_account: "bank", other: "other_asset" };

export function toRow(entity: SyncEntity, record: SyncableRecord): Row {
  switch (entity) {
    case "accounts": {
      const a = record as Account;
      return {
        ...baseToRow(a),
        name: a.name,
        account_type: a.type,
        currency: a.currency,
        opening_balance: a.openingBalance,
        opening_date: a.openingDate,
        icon: a.icon,
        color: a.color,
        notes: a.note,
        sort_order: a.sortOrder,
        include_in_net_worth: a.includeInNetWorth,
        is_active: a.isActive,
        is_archived: a.isArchived,
        hidden_on_dashboard: a.hiddenOnDashboard,
        credit_card: a.creditCard ?? null,
      };
    }
    case "categories": {
      const c = record as Category;
      return {
        ...baseToRow(c),
        category_type: c.kind,
        name: c.name,
        parent_id: c.parentId,
        icon: c.icon,
        color: c.color,
        sort_order: c.sortOrder,
        is_hidden: c.isHidden,
        is_archived: c.isArchived,
        is_system: c.systemKey !== null,
        system_key: c.systemKey,
      };
    }
    case "tags": {
      const t = record as Tag;
      return { ...baseToRow(t), name: t.name, color: t.color, is_archived: t.isArchived };
    }
    case "transactions": {
      const t = record as Transaction;
      return {
        ...baseToRow(t),
        kind: t.kind,
        title: t.title,
        occurred_at: t.occurredAt,
        occurred_date: t.occurredDate,
        entries: t.entries,
        fx_rate: t.fxRate,
        note: t.note,
        tag_ids: t.tagIds,
        investment_trade_id: t.investmentTradeId,
        recurring_rule_id: t.recurringRuleId,
        installment_plan_id: t.installmentPlanId,
        refund_of_id: t.refundOfId,
        external_id: t.externalId,
        source: t.source,
      };
    }
    case "investmentAssets": {
      const a = record as InvestmentAsset;
      return {
        ...baseToRow(a),
        asset_class: a.assetClass,
        symbol: a.symbol,
        name: a.name,
        market: a.market,
        exchange: a.exchange,
        currency: a.currency,
        price_scale: a.priceScale,
        quantity_scale: a.quantityScale,
        is_archived: a.isArchived,
        bond: a.bond ?? null,
        manual_price: a.manualPrice,
        manual_price_date: a.manualPriceDate,
      };
    }
    case "investmentTrades": {
      const t = record as InvestmentTrade;
      return {
        ...baseToRow(t),
        asset_id: t.assetId,
        type: t.type,
        trade_date: t.tradeDate,
        trade_time: t.tradeTime,
        quantity: t.quantity,
        price: t.price,
        fee: t.fee,
        tax: t.tax,
        gross_amount: t.grossAmount,
        split_ratio: t.splitRatio,
        cash_account_id: t.cashAccountId,
        transaction_id: t.transactionId,
        note: t.note,
      };
    }
    case "recurringRules": {
      const r = record as RecurringRule;
      return {
        ...baseToRow(r),
        title: r.title,
        kind: r.kind,
        amount: r.amount,
        account_id: r.accountId,
        to_account_id: r.toAccountId,
        category_id: r.categoryId,
        start_date: r.startDate,
        end_date: r.endDate,
        frequency: r.frequency,
        interval_count: r.interval,
        auto_create: r.autoCreate,
        is_paused: r.isPaused,
        last_handled_date: r.lastHandledDate,
        note: r.note,
        tag_ids: r.tagIds,
        asset_id: r.assetId,
      };
    }
    case "installmentPlans": {
      const p = record as InstallmentPlan;
      return {
        ...baseToRow(p),
        title: p.title,
        total_amount: p.totalAmount,
        periods: p.periods,
        fee: p.fee,
        first_date: p.firstDate,
        account_id: p.accountId,
        category_id: p.categoryId,
        generated_periods: p.generatedPeriods,
        status: p.status,
        note: p.note,
      };
    }
  }
}
export type AnyRecord = Account | Category | Tag | Transaction | InvestmentAsset | InvestmentTrade | RecurringRule | InstallmentPlan;

export function fromRow(entity: SyncEntity, row: Row): AnyRecord {
  const base = baseFromRow(row);
  switch (entity) {
    case "accounts": {
      const rawType = str(row.account_type, "other_asset");
      const a: Account = {
        ...base,
        name: str(row.name),
        type: (LEGACY_ACCOUNT_TYPE[rawType] ?? rawType) as AccountType,
        currency: str(row.currency, "TWD"),
        openingBalance: decStr(row.opening_balance),
        openingDate: str(row.opening_date).slice(0, 10),
        icon: str(row.icon, "wallet"),
        color: str(row.color, "#0f7a68"),
        note: str(row.notes),
        sortOrder: num(row.sort_order),
        includeInNetWorth: bool(row.include_in_net_worth, true),
        isActive: bool(row.is_active, true),
        isArchived: bool(row.is_archived),
        hiddenOnDashboard: bool(row.hidden_on_dashboard),
      };
      if (row.credit_card) a.creditCard = row.credit_card as Account["creditCard"];
      return a;
    }
    case "categories":
      return {
        ...base,
        kind: str(row.category_type) === "income" ? "income" : "expense",
        name: str(row.name),
        parentId: row.parent_id ? str(row.parent_id) : null,
        icon: str(row.icon, "circle-ellipsis"),
        color: str(row.color, "#64748b"),
        sortOrder: num(row.sort_order),
        isHidden: bool(row.is_hidden),
        isArchived: bool(row.is_archived),
        systemKey: row.system_key ? str(row.system_key) : null,
      } satisfies Category;
    case "tags":
      return { ...base, name: str(row.name), color: str(row.color, "#64748b"), isArchived: bool(row.is_archived) } satisfies Tag;
    case "transactions":
      return {
        ...base,
        kind: str(row.kind) as Transaction["kind"],
        title: str(row.title),
        occurredAt: row.occurred_at ? toTaipeiISO(str(row.occurred_at)) : "",
        occurredDate: str(row.occurred_date).slice(0, 10),
        entries: (row.entries as Transaction["entries"]) ?? [],
        fxRate: decOrNull(row.fx_rate),
        note: str(row.note),
        tagIds: Array.isArray(row.tag_ids) ? row.tag_ids.map(String) : [],
        investmentTradeId: (row.investment_trade_id as string | null) ?? null,
        recurringRuleId: (row.recurring_rule_id as string | null) ?? null,
        installmentPlanId: (row.installment_plan_id as string | null) ?? null,
        refundOfId: (row.refund_of_id as string | null) ?? null,
        externalId: (row.external_id as string | null) ?? null,
        source: (str(row.source, "app") as Transaction["source"]),
      } satisfies Transaction;
    case "investmentAssets": {
      const a: InvestmentAsset = {
        ...base,
        assetClass: str(row.asset_class) as InvestmentAsset["assetClass"],
        symbol: str(row.symbol),
        name: str(row.name),
        market: str(row.market, "TW") as InvestmentAsset["market"],
        exchange: str(row.exchange),
        currency: str(row.currency, "TWD"),
        priceScale: num(row.price_scale, 2),
        quantityScale: num(row.quantity_scale, 0),
        isArchived: bool(row.is_archived),
        manualPrice: decOrNull(row.manual_price),
        manualPriceDate: row.manual_price_date ? str(row.manual_price_date).slice(0, 10) : null,
      };
      if (row.bond) a.bond = row.bond as InvestmentAsset["bond"];
      return a;
    }
    case "investmentTrades":
      return {
        ...base,
        assetId: str(row.asset_id),
        type: str(row.type) as InvestmentTrade["type"],
        tradeDate: str(row.trade_date).slice(0, 10),
        tradeTime: str(row.trade_time, "00:00:00"),
        quantity: decStr(row.quantity),
        price: decStr(row.price),
        fee: decStr(row.fee),
        tax: decStr(row.tax),
        grossAmount: decStr(row.gross_amount),
        splitRatio: decOrNull(row.split_ratio),
        cashAccountId: (row.cash_account_id as string | null) ?? null,
        transactionId: (row.transaction_id as string | null) ?? null,
        note: str(row.note),
      } satisfies InvestmentTrade;
    case "recurringRules":
      return {
        ...base,
        title: str(row.title),
        kind: str(row.kind, "expense") as RecurringRule["kind"],
        amount: decStr(row.amount),
        accountId: str(row.account_id),
        toAccountId: row.to_account_id ? str(row.to_account_id) : null,
        categoryId: row.category_id ? str(row.category_id) : null,
        startDate: str(row.start_date).slice(0, 10),
        endDate: row.end_date ? str(row.end_date).slice(0, 10) : null,
        frequency: str(row.frequency, "monthly") as RecurringRule["frequency"],
        interval: num(row.interval_count, 1),
        autoCreate: bool(row.auto_create),
        isPaused: bool(row.is_paused),
        lastHandledDate: row.last_handled_date ? str(row.last_handled_date).slice(0, 10) : null,
        note: str(row.note),
        tagIds: Array.isArray(row.tag_ids) ? row.tag_ids.map(String) : [],
        assetId: row.asset_id ? str(row.asset_id) : null,
      } satisfies RecurringRule;
    case "installmentPlans":
      return {
        ...base,
        title: str(row.title),
        totalAmount: decStr(row.total_amount),
        periods: num(row.periods, 1),
        fee: decStr(row.fee),
        firstDate: str(row.first_date).slice(0, 10),
        accountId: str(row.account_id),
        categoryId: str(row.category_id),
        generatedPeriods: num(row.generated_periods),
        status: str(row.status, "active") as InstallmentPlan["status"],
        note: str(row.note),
      } satisfies InstallmentPlan;
  }
}
