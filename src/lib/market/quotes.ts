/**
 * 台股收盤價：下載、存入本機行情快取（priceQuotes）、判斷是否需要更新。
 *
 * - 行情只追蹤「目前持有」的股票；歷史月份只下載一次（存在本機，已結束的月份不再重抓）。
 * - 優先經由本站 /api/market/month 轉接（伺服器共用快取）；上市股票轉接失敗時改由瀏覽器
 *   直接向證交所查詢（證交所允許跨網域）。
 * - 失敗時保留最後有效價格，不寫入 0。
 * - priceQuotes 只在本機，不同步；任何時候都可以重新下載。
 */
import type { FinanceDB } from "@/lib/db/local-db";
import type { InvestmentAsset, InvestmentTrade, PriceQuote } from "@/lib/domain/types";
import { computeHolding } from "@/lib/finance/investments";
import { parseTwseMonth, twseMonthUrl, type MonthQuotes, type TwMarket } from "@/lib/market/parse";
import { nowISO } from "@/lib/utils/time";

export const SOURCE_LABEL: Record<string, string> = { TWSE: "證交所收盤價", TPEx: "櫃買中心收盤價" };

// ------------------------------------------------------------------ 時間（台北）

function taipeiParts(now: Date) {
  const t = new Date(now.getTime() + 8 * 3600_000);
  return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes(), weekday: t.getUTCDay() };
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 收盤資料公布時間（台北 14:30） */
export const CLOSE_MINUTES = 14 * 60 + 30;

/**
 * 最近一個「應該已有收盤價」的交易日（只排除週末；國定假日查不到資料時保留前一個價格）。
 */
export function expectedLatestTradingDate(now = new Date()): string {
  const p = taipeiParts(now);
  let d = p.minutes >= CLOSE_MINUTES ? p.date : addDays(p.date, -1);
  for (;;) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) return d;
    d = addDays(d, -1);
  }
}

export function currentTaipeiMonth(now = new Date()) {
  return taipeiParts(now).date.slice(0, 7);
}

export function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** from、to 皆為 YYYY-MM，含頭尾 */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let m = from;
  while (m <= to && out.length < 600) {
    out.push(m);
    const [y, mm] = m.split("-").map(Number);
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
  }
  return out;
}

/**
 * 是否需要重新檢查最新收盤價：
 * 已有「最近交易日」的價格 → 不需要；否則距上次檢查超過 1 小時才再試（假日、資料尚未公布）。
 */
export function needsRefresh(latestQuoteDate: string | null, lastCheckedAt: string | null, now = new Date()): boolean {
  const expected = expectedLatestTradingDate(now);
  if (latestQuoteDate && latestQuoteDate >= expected) return false;
  if (!lastCheckedAt) return true;
  return now.getTime() - new Date(lastCheckedAt).getTime() > 3600_000;
}

// ------------------------------------------------------------------ 下載

export class QuoteError extends Error {
  constructor(public code: "not_found" | "network", message: string) {
    super(message);
    this.name = "QuoteError";
  }
}

function hintOf(asset: Pick<InvestmentAsset, "exchange">): TwMarket | null {
  return asset.exchange === "TPEx" ? "TWO" : asset.exchange === "TWSE" ? "TW" : null;
}

/** 下載一檔股票一個月的收盤價。查無資料回傳 null；連線失敗丟出 QuoteError。 */
export async function fetchMonth(symbol: string, month: string, hint: TwMarket | null = null): Promise<MonthQuotes | null> {
  const q = new URLSearchParams({ symbol, month });
  if (hint) q.set("market", hint);
  try {
    const res = await fetch(`/api/market/month?${q}`, { cache: "no-store" });
    if (res.status === 404) return null;
    if (res.ok) return (await res.json()) as MonthQuotes;
  } catch {
    // 轉接失敗（離線或伺服器錯誤），下方改直接查詢
  }
  if (hint !== "TWO") {
    try {
      const res = await fetch(twseMonthUrl(symbol, month), { cache: "no-store" });
      if (res.ok) {
        const r = parseTwseMonth(await res.json(), symbol, month);
        if (r) return r;
      }
    } catch {
      // 忽略，統一回報連線失敗
    }
  }
  throw new QuoteError("network", "行情來源暫時無法連線，已保留最後的價格");
}

export interface LookupResult {
  symbol: string;
  name: string;
  exchange: "TWSE" | "TPEx";
  assetClass: "etf" | "stock";
  lastClose: { date: string; close: string } | null;
}

/** 新增股票時查詢代號：回傳名稱、上市或上櫃 */
export async function lookupSymbol(raw: string, now = new Date()): Promise<LookupResult | null> {
  const symbol = raw.trim().toUpperCase();
  const month = currentTaipeiMonth(now);
  let r = await fetchMonth(symbol, month);
  if (!r || r.bars.length === 0) r = (await fetchMonth(symbol, prevMonth(month))) ?? r;
  if (!r) return null;
  const last = r.bars.at(-1) ?? null;
  return {
    symbol,
    name: r.name,
    exchange: r.market === "TWO" ? "TPEx" : "TWSE",
    assetClass: symbol.startsWith("00") ? "etf" : "stock",
    lastClose: last ? { date: last.date, close: last.close } : null,
  };
}

// ------------------------------------------------------------------ 本機快取

const monthKey = (assetId: string, month: string) => `quotes:month:${assetId}:${month}`;
const checkKey = (assetId: string) => `quotes:checked:${assetId}`;

/** 寫入一個月的收盤價；已結束的月份標記為完整，之後不再下載 */
export async function storeMonth(db: FinanceDB, asset: InvestmentAsset, mq: MonthQuotes, complete: boolean) {
  const source = mq.market === "TWO" ? "TPEx" : "TWSE";
  const fetchedAt = nowISO();
  const rows: PriceQuote[] = mq.bars.map((b) => ({
    id: `${asset.id}:${b.date}`,
    assetId: asset.id,
    date: b.date,
    price: b.close,
    source,
    fetchedAt,
    isManual: false,
  }));
  await db.transaction("rw", db.priceQuotes, db.meta, async () => {
    if (rows.length) await db.priceQuotes.bulkPut(rows);
    await db.meta.put({ key: monthKey(asset.id, mq.month), value: { complete, fetchedAt, market: mq.market } });
  });
}

async function latestQuoteDate(db: FinanceDB, assetId: string): Promise<string | null> {
  const last = await db.priceQuotes.where("[assetId+date]").between([assetId, ""], [assetId, "\uffff"]).last();
  return last?.date ?? null;
}

/** 目前持有（數量 > 0）且未封存的股票 */
export function heldAssets(assets: InvestmentAsset[], trades: InvestmentTrade[]): InvestmentAsset[] {
  return assets.filter((a) => {
    if (a.deletedAt || a.isArchived || a.market !== "TW") return false;
    try {
      return computeHolding(trades.filter((t) => !t.deletedAt && t.assetId === a.id)).quantity.gt(0);
    } catch {
      return false;
    }
  });
}

export interface RefreshReport {
  updated: string[];
  failed: string[];
  skipped: number;
}

/**
 * 更新持有股票的最新收盤價。
 * force = false：只在需要時查詢（見 needsRefresh），App 開啟與回到前景時呼叫。
 */
export async function refreshLatestQuotes(db: FinanceDB, opts: { force?: boolean; now?: Date } = {}): Promise<RefreshReport> {
  const now = opts.now ?? new Date();
  const [assets, trades] = await Promise.all([db.investmentAssets.toArray(), db.investmentTrades.toArray()]);
  const report: RefreshReport = { updated: [], failed: [], skipped: 0 };
  const month = currentTaipeiMonth(now);
  for (const asset of heldAssets(assets, trades)) {
    const latest = await latestQuoteDate(db, asset.id);
    const checked = ((await db.meta.get(checkKey(asset.id)))?.value as string | undefined) ?? null;
    if (!opts.force && !needsRefresh(latest, checked, now)) {
      report.skipped++;
      continue;
    }
    try {
      const hint = hintOf(asset);
      const cur = await fetchMonth(asset.symbol, month, hint);
      if (cur) await storeMonth(db, asset, cur, false);
      // 月初還沒有成交資料時，補上個月（取得最後收盤價）
      if (!cur || cur.bars.length === 0) {
        const pm = prevMonth(month);
        const prev = await fetchMonth(asset.symbol, pm, hint);
        if (prev) await storeMonth(db, asset, prev, true);
      }
      if (!cur && !latest) report.failed.push(asset.symbol);
      else report.updated.push(asset.symbol);
      await db.meta.put({ key: checkKey(asset.id), value: now.toISOString() });
    } catch {
      report.failed.push(asset.symbol);
    }
  }
  return report;
}

/**
 * 補齊歷史收盤價（走勢圖用）：從第一筆交易的月份到上個月，尚未完整下載的月份逐月下載。
 * 只處理有交易紀錄的股票；每次請求間隔 400ms，避免對官方網站造成負擔。
 */
export async function ensureHistory(
  db: FinanceDB,
  opts: { now?: Date; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<{ fetched: number; failed: number }> {
  const now = opts.now ?? new Date();
  const [assets, trades] = await Promise.all([db.investmentAssets.toArray(), db.investmentTrades.toArray()]);
  const current = currentTaipeiMonth(now);
  const jobs: Array<{ asset: InvestmentAsset; month: string }> = [];
  for (const asset of assets) {
    if (asset.deletedAt || asset.market !== "TW") continue;
    const ts = trades.filter((t) => !t.deletedAt && t.assetId === asset.id);
    if (ts.length === 0) continue;
    const first = ts.reduce((m, t) => (t.tradeDate < m ? t.tradeDate : m), ts[0].tradeDate).slice(0, 7);
    // 已全部賣出的股票只需要到最後一筆交易的月份
    let last = current;
    try {
      if (computeHolding(ts).quantity.isZero()) last = ts.reduce((m, t) => (t.tradeDate > m ? t.tradeDate : m), first).slice(0, 7);
    } catch {
      // 交易資料有誤時照樣下載到本月
    }
    for (const month of monthsBetween(first, last)) {
      const meta = (await db.meta.get(monthKey(asset.id, month)))?.value as { complete?: boolean } | undefined;
      if (meta?.complete) continue;
      if (month === current && meta) continue; // 本月由 refreshLatestQuotes 負責
      jobs.push({ asset, month });
    }
  }
  let fetched = 0, failed = 0;
  for (const [i, { asset, month }] of jobs.entries()) {
    if (opts.signal?.aborted) break;
    opts.onProgress?.(i, jobs.length);
    try {
      const mq = await fetchMonth(asset.symbol, month, hintOf(asset));
      if (mq) {
        await storeMonth(db, asset, mq, month < current);
      } else if (month < current) {
        // 該月確實沒有資料（尚未上市、暫停交易）：記為完整，避免重複查詢
        await db.meta.put({ key: monthKey(asset.id, month), value: { complete: true, fetchedAt: nowISO(), market: null } });
      }
      fetched++;
    } catch {
      failed++;
    }
    if (i < jobs.length - 1) await new Promise((r) => setTimeout(r, 400));
  }
  opts.onProgress?.(jobs.length, jobs.length);
  return { fetched, failed };
}
