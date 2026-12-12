/**
 * CSV 匯入匯出（Phase 8）。
 * - 匯出：交易、投資交易。UTF-8 加 BOM（Excel 直接開啟不亂碼）；防止試算表公式注入。
 * - 匯入：通用 CSV ＋ 欄位對應（任何銀行匯出的檔案都能用），支援 UTF-8 與 Big5。
 *   匯入前預覽每一列的結果與錯誤原因；重複檢查；確認後在一個資料庫交易內一次寫入（失敗不留半套資料）。
 * 只匯入收入與支出（轉帳、投資請在 App 內輸入）；外幣帳戶暫不支援匯入。
 */
import type {
  Account,
  Category,
  InvestmentAsset,
  InvestmentTrade,
  Tag,
  Transaction,
} from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { newRecordBase } from "@/lib/db/repository";
import { buildExpenseEntries, buildIncomeEntries, displayAmount, validateEntries } from "@/lib/finance/ledger";
import { dec, toStr } from "@/lib/money/decimal";
import { uuid } from "@/lib/utils/id";
import { localDate, localTime, nowISO, toOccurredAt } from "@/lib/utils/time";

// ------------------------------------------------------------------ 讀寫 CSV 文字

/** 解碼檔案：先試 UTF-8（含 BOM），失敗再用 Big5（台灣銀行常見） */
export function decodeCsv(buf: ArrayBuffer): { text: string; encoding: "UTF-8" | "Big5" } {
  const bytes = new Uint8Array(buf);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: text.replace(/^﻿/, ""), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("big5").decode(bytes), encoding: "Big5" };
  }
}

function detectDelimiter(firstLine: string): string {
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

/** RFC 4180：支援引號、引號內換行與逗號、"" 跳脫；自動判斷逗號／分號／Tab */
export function parseCsv(text: string): string[][] {
  const delim = detectDelimiter(text.slice(0, text.search(/\r?\n|$/)));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

const NUMERIC = /^-?\d+(\.\d+)?$/;
/** 試算表公式注入防護：= + - @ 開頭且不是數字的內容前面加 ' */
function safeCell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && !NUMERIC.test(v) ? `'${v}` : v;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = safeCell(v === null || v === undefined ? "" : String(v));
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";
}

// ------------------------------------------------------------------ 匯出

const KIND_LABEL: Record<Transaction["kind"], string> = {
  income: "收入",
  expense: "支出",
  transfer: "轉帳",
  balance_adjustment: "餘額調整",
  card_payment: "信用卡繳款",
  refund: "退款",
  investment_buy: "買入",
  investment_sell: "賣出",
  dividend: "股息",
  fx_exchange: "換匯",
};

export function categoryPath(c: Category | undefined, all: Map<string, Category>): string {
  if (!c) return "";
  const p = c.parentId ? all.get(c.parentId) : undefined;
  return p ? `${p.name}／${c.name}` : c.name;
}

export const TX_HEADER = ["日期", "時間", "類型", "名稱", "金額", "幣別", "帳戶", "轉入帳戶", "分類", "標籤", "備註"];

export function transactionsCsv(
  txs: Transaction[],
  ctx: { accounts: Account[]; categories: Category[]; tags: Tag[] },
  range?: { from?: string; to?: string },
): { csv: string; count: number } {
  const acc = new Map(ctx.accounts.map((a) => [a.id, a]));
  const cat = new Map(ctx.categories.map((c) => [c.id, c]));
  const tag = new Map(ctx.tags.map((t) => [t.id, t]));
  const list = txs
    .filter((t) => !t.deletedAt && (!range?.from || t.occurredDate >= range.from) && (!range?.to || t.occurredDate <= range.to))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const rows = list.map((t) => {
    const accEntries = t.entries.filter((e) => e.role === "account");
    const out = accEntries.find((e) => dec(e.amount).isNegative()) ?? accEntries[0];
    const into = accEntries.find((e) => e !== out && !dec(e.amount).isNegative());
    const isMove = t.kind === "transfer" || t.kind === "card_payment" || t.kind === "fx_exchange";
    const c = t.entries.find((e) => e.role !== "account" && e.categoryId);
    const { amount } = displayAmount(t);
    return [
      t.occurredDate,
      localTime(new Date(t.occurredAt)),
      KIND_LABEL[t.kind],
      t.title,
      toStr(amount),
      (out ?? t.entries[0])?.currency ?? "TWD",
      out?.accountId ? (acc.get(out.accountId)?.name ?? "") : "",
      isMove && into?.accountId ? (acc.get(into.accountId)?.name ?? "") : "",
      categoryPath(c?.categoryId ? cat.get(c.categoryId) : undefined, cat),
      t.tagIds.map((id) => tag.get(id)?.name ?? "").filter(Boolean).join("、"),
      t.note,
    ];
  });
  return { csv: toCsv([TX_HEADER, ...rows]), count: rows.length };
}

const TRADE_LABEL: Record<InvestmentTrade["type"], string> = {
  buy: "買入",
  sell: "賣出",
  dividend: "現金股利",
  interest: "利息",
  split: "分割",
  stock_dividend: "股票股利",
  return_of_capital: "退還股本",
};

export function tradesCsv(trades: InvestmentTrade[], ctx: { assets: InvestmentAsset[]; accounts: Account[] }): { csv: string; count: number } {
  const asset = new Map(ctx.assets.map((a) => [a.id, a]));
  const acc = new Map(ctx.accounts.map((a) => [a.id, a]));
  const list = trades
    .filter((t) => !t.deletedAt)
    .sort((a, b) => `${a.tradeDate}${a.tradeTime}`.localeCompare(`${b.tradeDate}${b.tradeTime}`));
  const rows = list.map((t) => {
    const a = asset.get(t.assetId);
    return [
      t.tradeDate,
      a?.symbol ?? "",
      a?.name ?? "",
      TRADE_LABEL[t.type],
      t.quantity,
      t.price,
      t.fee,
      t.tax,
      t.grossAmount,
      t.splitRatio ?? "",
      a?.currency ?? "",
      t.cashAccountId ? (acc.get(t.cashAccountId)?.name ?? "") : "",
      t.note,
    ];
  });
  const header = ["日期", "代號", "名稱", "類型", "股數", "價格", "手續費", "交易稅", "配發金額", "分割比例", "幣別", "現金帳戶", "備註"];
  return { csv: toCsv([header, ...rows]), count: rows.length };
}

// ------------------------------------------------------------------ 匯入：欄位對應

export type Direction = "expense" | "income" | "sign" | "sign_reversed" | "type_column" | "two_columns";

export const DIRECTION_LABEL: Record<Direction, string> = {
  expense: "全部都是支出",
  income: "全部都是收入",
  sign: "負數是支出、正數是收入",
  sign_reversed: "正數是支出、負數是收入（信用卡帳單常見）",
  type_column: "依「類型」欄（支出／收入）",
  two_columns: "支出、收入分成兩欄",
};

/** 欄位索引；-1 = 不使用 */
export interface CsvMapping {
  hasHeader: boolean;
  date: number;
  time: number;
  amount: number;
  /** two_columns 時使用 */
  outAmount: number;
  inAmount: number;
  title: number;
  category: number;
  note: number;
  type: number;
  account: number;
  direction: Direction;
}

export const FIELD_LABEL: Record<Exclude<keyof CsvMapping, "hasHeader" | "direction">, string> = {
  date: "日期",
  time: "時間",
  amount: "金額",
  outAmount: "支出金額",
  inAmount: "收入金額",
  title: "名稱／摘要",
  category: "分類",
  note: "備註",
  type: "類型",
  account: "帳戶",
};

const HINTS: [keyof typeof FIELD_LABEL, RegExp][] = [
  ["date", /^(交易)?日期$|交易日|記帳日|入帳日|消費日|^date$/i],
  ["time", /時間|^time$/i],
  ["outAmount", /支出金額|提款|支出$|^支出|扣款|debit|withdraw/i],
  ["inAmount", /存入|收入金額|^收入$|入帳金額|credit|deposit/i],
  ["amount", /金額|amount/i],
  ["title", /名稱|摘要|說明|項目|商店|消費明細|交易內容|description|title|memo$/i],
  ["category", /分類|類別|category/i],
  ["note", /備註|附註|note/i],
  ["type", /類型|收支|type/i],
  ["account", /^帳戶|account/i],
];

/** 依標題猜欄位（使用者可再修改） */
export function guessMapping(header: string[]): CsvMapping {
  const m: CsvMapping = {
    hasHeader: true, date: -1, time: -1, amount: -1, outAmount: -1, inAmount: -1,
    title: -1, category: -1, note: -1, type: -1, account: -1, direction: "sign",
  };
  const used = new Set<number>();
  for (const [field, re] of HINTS) {
    const i = header.findIndex((h, idx) => !used.has(idx) && re.test(h.trim()));
    if (i >= 0) {
      m[field] = i;
      used.add(i);
    }
  }
  // 「轉入帳戶」不是帳戶欄
  if (m.account >= 0 && /轉入/.test(header[m.account])) m.account = -1;
  if (m.outAmount >= 0 && m.inAmount >= 0) m.direction = "two_columns";
  else if (m.type >= 0) m.direction = "type_column";
  // 第一列就是資料（沒有標題）：依內容猜日期與金額欄
  const dateCol = header.findIndex((h) => parseDateCell(h));
  if (dateCol >= 0) {
    const amountCol = header.findIndex((h, i) => i !== dateCol && /\d/.test(h) && typeof parseAmountCell(h) === "string" && parseAmountCell(h) !== "invalid");
    const titleCol = header.findIndex((h, i) => i !== dateCol && i !== amountCol && h && !/^[\d\s,.$()-]+$/.test(h));
    return { ...m, hasHeader: false, date: dateCol, amount: amountCol, title: titleCol, time: -1, outAmount: -1, inAmount: -1, category: -1, note: -1, type: -1, account: -1, direction: "sign" };
  }
  return m;
}

export const headerKey = (header: string[]) => `csv:mapping:${header.join("|")}`;

// ------------------------------------------------------------------ 匯入：解析每一列

/** 支援 2026-12-01、2026/12/1、2026.12.01、20261201、民國 115/12/01、2026年12月1日（可附時間） */
export function parseDateCell(raw: string): { date: string; time: string | null } | null {
  const s = raw.trim().replace(/\s+/g, " ");
  let y: number, mo: number, d: number;
  let rest = "";
  let m = s.match(/^(\d{2,4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(.*)$/);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
    if (m[1].length <= 3) y += 1911; // 民國年
  } else if ((m = s.match(/^(\d{4})(\d{2})(\d{2})(.*)$/))) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
  } else if ((m = s.match(/^(\d{3})(\d{2})(\d{2})(.*)$/))) {
    [y, mo, d] = [Number(m[1]) + 1911, Number(m[2]), Number(m[3])];
    rest = m[4];
  } else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1990 || y > 2100 || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const date = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = rest.match(/(\d{1,2}):(\d{2})/);
  return { date, time: t ? parseTimeCell(t[0]) : null };
}

export function parseTimeCell(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/** 金額：允許千分位、$、NT$、元、括號負數、結尾負號；最多 2 位小數。空白回傳 null */
export function parseAmountCell(raw: string): string | null | "invalid" {
  let s = raw.trim().replace(/\s/g, "");
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    neg = !neg;
    s = s.slice(0, -1);
  }
  s = s.replace(/^(NT\$|NTD|TWD|\$|＄)/i, "").replace(/(元|NTD|TWD)$/i, "").replaceAll(",", "").replaceAll("，", "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return "invalid";
  const v = dec(s);
  return toStr(neg ? v.neg() : v);
}

export interface ImportContext {
  accounts: Account[];
  categories: Category[];
  /** 沒有帳戶欄或找不到帳戶時使用 */
  accountId: string;
  /** 已存在的交易（重複檢查） */
  existing: Transaction[];
}

export type RowStatus = "ok" | "duplicate" | "similar" | "error";

export interface ImportRow {
  line: number;
  status: RowStatus;
  error?: string;
  warnings: string[];
  kind?: "income" | "expense";
  date?: string;
  time?: string;
  title?: string;
  amount?: string;
  accountId?: string;
  categoryId?: string;
  note?: string;
  externalId?: string;
}

const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");

/** 兩個不同種子的 53 位元雜湊（cyrb53）組成識別碼：同一份檔案再匯入時用來判斷重複 */
function cyrb53(str: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
const hash = (s: string) => cyrb53(s, 1) + cyrb53(s, 2);

function findCategory(name: string, kind: "income" | "expense", cats: Category[]): Category | undefined {
  const n = name.replace(/^收入[:：]/, "").trim();
  if (!n) return undefined;
  const pool = cats.filter((c) => c.kind === kind && !c.deletedAt && !c.isArchived);
  const [p, child] = n.split(/[／/]/).map((x) => x.trim());
  if (child) {
    const parent = pool.find((c) => !c.parentId && c.name === p);
    return parent ? pool.find((c) => c.parentId === parent.id && c.name === child) : undefined;
  }
  return pool.find((c) => c.name === n && !c.parentId) ?? pool.find((c) => c.name === n);
}

const fallbackCategory = (kind: "income" | "expense", cats: Category[]) =>
  cats.find((c) => !c.deletedAt && c.systemKey === `${kind}_other`) ??
  cats.find((c) => !c.deletedAt && c.kind === kind && !c.parentId && !c.isArchived);

function kindFromText(s: string): "income" | "expense" | null {
  if (/轉帳|轉出|轉入|買入|賣出|股息|換匯/.test(s)) return null;
  if (/支出|支|出|消費|扣款|提款|expense|debit/i.test(s)) return "expense";
  if (/收入|收|入|存入|存款|income|credit|退款/i.test(s)) return "income";
  return null;
}

export const MAX_IMPORT_ROWS = 5000;

export function buildImportRows(rows: string[][], m: CsvMapping, ctx: ImportContext): ImportRow[] {
  const body = m.hasHeader ? rows.slice(1) : rows;
  const offset = m.hasHeader ? 2 : 1;
  const accById = new Map(ctx.accounts.map((a) => [a.id, a]));
  const extIds = new Set(ctx.existing.filter((t) => !t.deletedAt && t.externalId).map((t) => t.externalId!));
  const manual = ctx.existing.filter((t) => !t.deletedAt && (t.kind === "income" || t.kind === "expense"));
  const seen = new Map<string, number>();

  return body.slice(0, MAX_IMPORT_ROWS).map((r, idx): ImportRow => {
    const line = idx + offset;
    const warnings: string[] = [];
    const fail = (error: string): ImportRow => ({ line, status: "error", error, warnings });

    const d = parseDateCell(cell(r, m.date));
    if (!d) return fail(m.date < 0 ? "沒有指定日期欄" : `日期無法辨識：「${cell(r, m.date)}」`);
    let time = d.time;
    if (m.time >= 0 && cell(r, m.time)) {
      time = parseTimeCell(cell(r, m.time));
      if (!time) warnings.push(`時間無法辨識，改用 12:00`);
    }

    let amount: string;
    let kind: "income" | "expense";
    if (m.direction === "two_columns") {
      const out = parseAmountCell(cell(r, m.outAmount));
      const inn = parseAmountCell(cell(r, m.inAmount));
      if (out === "invalid" || inn === "invalid") return fail("金額格式錯誤");
      const o = out && !dec(out).isZero() ? out : null;
      const i = inn && !dec(inn).isZero() ? inn : null;
      if (o && i) return fail("同一列同時有支出與收入金額");
      if (!o && !i) return fail("沒有金額");
      kind = o ? "expense" : "income";
      amount = toStr(dec((o ?? i)!).abs());
    } else {
      if (m.amount < 0) return fail("沒有指定金額欄");
      const a = parseAmountCell(cell(r, m.amount));
      if (a === "invalid") return fail(`金額格式錯誤：「${cell(r, m.amount)}」`);
      if (a === null || dec(a).isZero()) return fail("金額是空白或 0");
      const v = dec(a);
      if (m.direction === "expense" || m.direction === "income") kind = m.direction;
      else if (m.direction === "sign") kind = v.isNegative() ? "expense" : "income";
      else if (m.direction === "sign_reversed") kind = v.isNegative() ? "income" : "expense";
      else {
        const k = kindFromText(cell(r, m.type));
        if (!k) return fail(cell(r, m.type) ? `類型「${cell(r, m.type)}」只能是支出或收入（轉帳、投資請在 App 內輸入）` : "類型是空白");
        kind = k;
      }
      amount = toStr(v.abs());
    }

    let accountId = ctx.accountId;
    const accName = cell(r, m.account);
    if (accName) {
      const a = ctx.accounts.find((x) => x.name === accName && !x.deletedAt);
      if (a) accountId = a.id;
      else warnings.push(`找不到帳戶「${accName}」，改用選擇的帳戶`);
    }
    const account = accById.get(accountId);
    if (!account || account.deletedAt) return fail("帳戶不存在");
    if (account.currency !== "TWD") return fail(`外幣帳戶（${account.name}）暫不支援匯入`);

    const catName = cell(r, m.category);
    let category = catName ? findCategory(catName, kind, ctx.categories) : undefined;
    if (catName && !category) warnings.push(`找不到分類「${catName}」，改用「其他」`);
    category ??= fallbackCategory(kind, ctx.categories);
    if (!category) return fail("找不到可用的分類");

    const title = cell(r, m.title).slice(0, 100);
    const note = cell(r, m.note).slice(0, 500);
    const t = time ?? "12:00";

    // 同一份檔案中完全相同的列，以出現次序區分（兩杯同價的咖啡都會匯入）
    const sig = [d.date, t, kind, amount, title, accountId].join("|");
    const nth = (seen.get(sig) ?? 0) + 1;
    seen.set(sig, nth);
    const externalId = `csv:${hash(`${sig}|${nth}`)}`;

    const base: ImportRow = {
      line, status: "ok", warnings, kind, date: d.date, time: t, title, amount, accountId, categoryId: category.id, note, externalId,
    };
    if (extIds.has(externalId)) return { ...base, status: "duplicate" };
    const similar = manual.some(
      (x) =>
        x.occurredDate === d.date &&
        x.kind === kind &&
        x.entries.some((e) => e.role === "account" && e.accountId === accountId && dec(e.amount).abs().eq(dec(amount))),
    );
    return similar ? { ...base, status: "similar" } : base;
  });
}

export function summarizeRows(rows: ImportRow[]) {
  const c = { ok: 0, duplicate: 0, similar: 0, error: 0 };
  for (const r of rows) c[r.status]++;
  return c;
}

/**
 * 寫入：includeSimilar = 是否也匯入「疑似重複」（與手動記錄的同日同額）。
 * 一個資料庫交易內完成；任一筆失敗整批不寫入。回傳新增筆數。
 */
export async function commitImport(db: FinanceDB, rows: ImportRow[], includeSimilar: boolean): Promise<number> {
  const pick = rows.filter((r) => r.status === "ok" || (includeSimilar && r.status === "similar"));
  const now = nowISO();
  let added = 0;
  await db.transaction("rw", db.transactions, db.syncQueue, async () => {
    for (const r of pick) {
      if (await db.transactions.where("externalId").equals(r.externalId!).first()) continue;
      const p = { accountId: r.accountId!, categoryId: r.categoryId!, amount: r.amount!, currency: "TWD" };
      const entries = r.kind === "expense" ? buildExpenseEntries(p) : buildIncomeEntries(p);
      validateEntries(r.kind!, entries);
      const tx: Transaction = {
        ...newRecordBase(now),
        id: uuid(),
        kind: r.kind!,
        title: r.title ?? "",
        occurredAt: toOccurredAt(r.date!, r.time!),
        occurredDate: r.date!,
        entries,
        fxRate: null,
        note: r.note ?? "",
        tagIds: [],
        investmentTradeId: null,
        recurringRuleId: null,
        installmentPlanId: null,
        refundOfId: null,
        externalId: r.externalId!,
        source: "import",
      };
      await db.transactions.add(tx);
      await db.syncQueue.add({
        opId: uuid(),
        entity: "transactions",
        recordId: tx.id,
        op: "upsert",
        revision: tx.revision,
        createdAt: now,
        attempts: 0,
        lastError: null,
        status: "pending",
      });
      added++;
    }
  });
  return added;
}

export const csvFileName = (prefix: string, now = new Date()) =>
  `${prefix}-${localDate(now).replaceAll("-", "")}.csv`;
