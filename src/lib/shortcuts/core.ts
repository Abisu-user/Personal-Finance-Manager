/**
 * iPhone 捷徑 API 的純函式：解析請求、找分類與帳戶、建立分錄、組出回應文字。
 * 伺服器路由（src/app/api/v1/shortcuts/*）與單元測試共用；不依賴資料庫。
 */
import { LedgerError, buildExpenseEntries, buildIncomeEntries, buildTransferEntries, validateEntries } from "@/lib/finance/ledger";
import type { TransactionEntry, TransactionKind } from "@/lib/domain/types";
import { formatMoney } from "@/lib/money/decimal";
import { localDate, localTime, toOccurredAt } from "@/lib/utils/time";

export const API_VERSION = "1";

export interface ShortcutAccount {
  id: string;
  name: string;
  type: string;
  currency: string;
  isActive: boolean;
  isArchived: boolean;
}

export interface ShortcutCategory {
  id: string;
  name: string;
  kind: "income" | "expense";
  parentId: string | null;
  isHidden: boolean;
  isArchived: boolean;
  systemKey: string | null;
}

export interface ShortcutContext {
  tokenId: string;
  scopes: string[];
  defaultAccountId: string | null;
  accounts: ShortcutAccount[];
  categories: ShortcutCategory[];
}

export type ErrorCode =
  | "unauthorized"
  | "invalid_token"
  | "revoked_token"
  | "rate_limited"
  | "forbidden"
  | "invalid_json"
  | "invalid_request"
  | "missing_external_id"
  | "invalid_amount"
  | "unknown_category"
  | "ambiguous_category"
  | "unknown_account"
  | "no_default_account"
  | "invalid_kind"
  | "invalid_date"
  | "server_error"
  | "unavailable";

/** 錯誤代碼 → HTTP 狀態與給使用者看的中文訊息（捷徑直接顯示 message） */
export const ERRORS: Record<ErrorCode, { status: number; message: string }> = {
  unauthorized: { status: 401, message: "缺少 Token：請在捷徑的「標頭」加入 Authorization: Bearer 你的Token" },
  invalid_token: { status: 401, message: "Token 無效：請到 App「更多 → iPhone 捷徑」重新複製 Token" },
  revoked_token: { status: 401, message: "這個 Token 已撤銷，請建立新的 Token" },
  rate_limited: { status: 429, message: "請求太頻繁，請稍等一分鐘再試" },
  forbidden: { status: 403, message: "這個 Token 沒有這項權限，請到 App 調整權限範圍" },
  invalid_json: { status: 400, message: "資料格式錯誤：請求內容必須是 JSON" },
  invalid_request: { status: 400, message: "資料格式錯誤" },
  missing_external_id: { status: 400, message: "缺少 externalId（防止重複記帳用），請照教學設定" },
  invalid_amount: { status: 400, message: "金額必須大於 0" },
  unknown_category: { status: 400, message: "找不到這個分類" },
  ambiguous_category: { status: 400, message: "有多個同名分類，請改用分類清單選擇" },
  unknown_account: { status: 400, message: "找不到這個帳戶" },
  no_default_account: { status: 400, message: "沒有指定帳戶：請在 App 為這個 Token 設定預設帳戶" },
  invalid_kind: { status: 400, message: "只能記收入、支出或轉帳" },
  invalid_date: { status: 400, message: "日期或時間格式錯誤（日期 YYYY-MM-DD、時間 HH:mm）" },
  server_error: { status: 500, message: "伺服器錯誤，請稍後再試" },
  unavailable: { status: 503, message: "雲端暫時無法連線，請稍後再試" },
};

export class ShortcutError extends Error {
  constructor(
    public code: ErrorCode,
    message?: string,
  ) {
    super(message ?? ERRORS[code].message);
    this.name = "ShortcutError";
  }
}

// ------------------------------------------------------------------ 分類清單

const usable = <T extends { isArchived: boolean }>(x: T & { isHidden?: boolean }) => !x.isArchived && !x.isHidden;

/** 分類顯示名稱：子分類為「父／子」 */
export function categoryLabel(c: ShortcutCategory, all: ShortcutCategory[]): string {
  const parent = c.parentId ? all.find((p) => p.id === c.parentId) : null;
  return parent ? `${parent.name}／${c.name}` : c.name;
}

/**
 * 捷徑「從清單中選擇」用的字典：顯示名稱 → 分類 id。
 * 支出在前，收入加上「收入：」前綴；手續費、股息、利息等系統分類不列出（「其他」會列出）。
 */
const HIDDEN_SYSTEM_KEYS = new Set(["fee", "dividend", "interest", "investment_income"]);

export function categoryChoices(ctx: ShortcutContext, kind?: "income" | "expense"): Record<string, string> {
  const out: Record<string, string> = {};
  const all = ctx.categories;
  for (const k of ["expense", "income"] as const) {
    if (kind && kind !== k) continue;
    for (const c of all) {
      if (c.kind !== k || !usable(c) || (c.systemKey && HIDDEN_SYSTEM_KEYS.has(c.systemKey))) continue;
      if (c.parentId) {
        const p = all.find((x) => x.id === c.parentId);
        if (!p || !usable(p)) continue;
      }
      const label = (k === "income" && !kind ? "收入：" : "") + categoryLabel(c, all);
      if (!(label in out)) out[label] = c.id;
    }
  }
  return out;
}

export function accountChoices(ctx: ShortcutContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of ctx.accounts) if (a.isActive && !a.isArchived && !(a.name in out)) out[a.name] = a.id;
  return out;
}

// ------------------------------------------------------------------ 新增交易

export interface ShortcutRequest {
  type?: "income" | "expense" | "transfer";
  amount: string;
  categoryId?: string;
  category?: string;
  accountId?: string;
  account?: string;
  toAccountId?: string;
  toAccount?: string;
  title?: string;
  note?: string;
  date?: string;
  time?: string;
  externalId: string;
}

const strOrUndef = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v).trim());

/** 驗證 JSON 欄位。金額可為數字或字串（允許千分位與 $）。 */
export function parseRequest(body: unknown, headerKey?: string | null): ShortcutRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ShortcutError("invalid_json");
  const b = body as Record<string, unknown>;
  const externalId = strOrUndef(b.externalId) ?? strOrUndef(b.idempotencyKey) ?? strOrUndef(headerKey);
  if (!externalId) throw new ShortcutError("missing_external_id");
  if (externalId.length > 100) throw new ShortcutError("invalid_request", "externalId 太長（最多 100 字）");
  const rawAmount = String(b.amount ?? "").replace(/[,\s$＄]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(rawAmount) || Number(rawAmount) <= 0) throw new ShortcutError("invalid_amount");
  const type = strOrUndef(b.type);
  if (type && !["income", "expense", "transfer"].includes(type)) throw new ShortcutError("invalid_kind");
  const date = strOrUndef(b.date);
  const time = strOrUndef(b.time);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ShortcutError("invalid_date");
  if (time && !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) throw new ShortcutError("invalid_date");
  return {
    type: type as ShortcutRequest["type"],
    amount: rawAmount.replace(/^0+(?=\d)/, ""),
    categoryId: strOrUndef(b.categoryId),
    category: strOrUndef(b.category),
    accountId: strOrUndef(b.accountId),
    account: strOrUndef(b.account),
    toAccountId: strOrUndef(b.toAccountId),
    toAccount: strOrUndef(b.toAccount),
    title: strOrUndef(b.title)?.slice(0, 100),
    note: strOrUndef(b.note)?.slice(0, 500),
    date,
    time,
    externalId,
  };
}

function findCategory(ctx: ShortcutContext, req: ShortcutRequest): ShortcutCategory {
  const cats = ctx.categories.filter((c) => !c.isArchived);
  if (req.categoryId) {
    const c = cats.find((x) => x.id === req.categoryId);
    if (!c) throw new ShortcutError("unknown_category");
    return c;
  }
  if (!req.category) throw new ShortcutError("unknown_category", "請選擇分類");
  // 接受「名稱」、「父／子」、「收入：名稱」
  let name = req.category;
  let kind: "income" | "expense" | undefined = req.type === "income" || req.type === "expense" ? req.type : undefined;
  if (name.startsWith("收入：") || name.startsWith("收入:")) {
    kind = "income";
    name = name.slice(3);
  }
  const matches = cats.filter((c) => (!kind || c.kind === kind) && (c.name === name || categoryLabel(c, ctx.categories) === name));
  if (matches.length === 0) throw new ShortcutError("unknown_category", `找不到分類「${req.category}」`);
  if (matches.length > 1) throw new ShortcutError("ambiguous_category");
  return matches[0];
}

function findAccount(ctx: ShortcutContext, id: string | undefined, name: string | undefined, fallback: string | null): ShortcutAccount {
  const list = ctx.accounts;
  let a: ShortcutAccount | undefined;
  if (id) a = list.find((x) => x.id === id);
  else if (name) {
    const m = list.filter((x) => x.name === name);
    if (m.length > 1) throw new ShortcutError("unknown_account", `有多個名為「${name}」的帳戶，請改用帳戶清單選擇`);
    a = m[0];
  } else if (fallback) a = list.find((x) => x.id === fallback);
  else throw new ShortcutError("no_default_account");
  if (!a) throw new ShortcutError("unknown_account", name ? `找不到帳戶「${name}」` : undefined);
  if (!a.isActive || a.isArchived) throw new ShortcutError("unknown_account", `帳戶「${a.name}」已停用或封存`);
  return a;
}

export interface BuiltTransaction {
  kind: Extract<TransactionKind, "income" | "expense" | "transfer" | "card_payment">;
  title: string;
  note: string;
  occurredAt: string;
  occurredDate: string;
  entries: TransactionEntry[];
  externalId: string;
  /** 給捷徑顯示的摘要 */
  summary: { amount: string; category: string | null; account: string; toAccount: string | null };
}

/** 依請求與使用者資料建立交易（分錄已通過 validateEntries） */
export function buildShortcutTransaction(ctx: ShortcutContext, req: ShortcutRequest, now = new Date()): BuiltTransaction {
  const date = req.date ?? localDate(now);
  const time = req.time ?? localTime(now);
  const occurredAt = toOccurredAt(date, time.slice(0, 5));
  if (Number.isNaN(new Date(occurredAt).getTime())) throw new ShortcutError("invalid_date");

  try {
    if (req.type === "transfer") {
      const from = findAccount(ctx, req.accountId, req.account, ctx.defaultAccountId);
      if (!req.toAccountId && !req.toAccount) throw new ShortcutError("unknown_account", "請選擇轉入帳戶");
      const to = findAccount(ctx, req.toAccountId, req.toAccount, null);
      if (from.currency !== to.currency) throw new ShortcutError("invalid_request", "捷徑目前只支援相同幣別的轉帳");
      const kind = to.type === "credit_card" ? "card_payment" : "transfer";
      const entries = buildTransferEntries({ fromAccountId: from.id, toAccountId: to.id, amountOut: req.amount, currencyOut: from.currency });
      validateEntries(kind, entries);
      return {
        kind,
        title: req.title ?? (kind === "card_payment" ? "信用卡繳款" : `轉帳到 ${to.name}`),
        note: req.note ?? "",
        occurredAt,
        occurredDate: date,
        entries,
        externalId: req.externalId,
        summary: { amount: req.amount, category: null, account: from.name, toAccount: to.name },
      };
    }
    const cat = findCategory(ctx, req);
    if (req.type && req.type !== cat.kind)
      throw new ShortcutError("unknown_category", `「${cat.name}」是${cat.kind === "income" ? "收入" : "支出"}分類`);
    const acc = findAccount(ctx, req.accountId, req.account, ctx.defaultAccountId);
    const build = cat.kind === "income" ? buildIncomeEntries : buildExpenseEntries;
    const entries = build({ accountId: acc.id, categoryId: cat.id, amount: req.amount, currency: acc.currency });
    validateEntries(cat.kind, entries);
    return {
      kind: cat.kind,
      title: req.title ?? cat.name,
      note: req.note ?? "",
      occurredAt,
      occurredDate: date,
      entries,
      externalId: req.externalId,
      summary: { amount: req.amount, category: categoryLabel(cat, ctx.categories), account: acc.name, toAccount: null },
    };
  } catch (e) {
    if (e instanceof LedgerError) throw new ShortcutError("invalid_request", e.message);
    throw e;
  }
}

/** 成功訊息，例如「已記帳：午餐 $120（餐飲，現金）」 */
export function successMessage(tx: BuiltTransaction, duplicate: boolean): string {
  const s = tx.summary;
  const money = formatMoney(s.amount, "TWD");
  const head = duplicate ? "這筆已經記過了，沒有重複記帳" : tx.kind === "income" ? "已記收入" : tx.kind === "expense" ? "已記帳" : "已記轉帳";
  if (s.toAccount) return `${head}：${s.account} → ${s.toAccount} ${money}`;
  return `${head}：${tx.title} ${money}（${s.category}，${s.account}）`;
}

/** 從 Authorization 標頭取出 Token（接受 "Bearer xxx" 或只有 xxx） */
export function tokenFromHeader(h: string | null): string | null {
  if (!h) return null;
  const t = h.replace(/^Bearer\s+/i, "").trim();
  return t || null;
}
