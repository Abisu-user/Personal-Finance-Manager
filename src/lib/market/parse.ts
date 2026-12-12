/**
 * 台股官方公開資料解析（純函式，伺服器與瀏覽器共用）。
 *
 * 來源（皆為收盤後的每日成交資訊，一次一檔、一個月）：
 * - 上市（證交所）：https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=YYYYMMDD&stockNo=XXXX&response=json
 * - 上櫃（櫃買中心）：https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=XXXX&date=YYYY/MM/DD&response=json
 * 日期為民國年（115/12/01），數字含千分位；沒有成交的日子收盤價為 "--"，略過。
 */
export type TwMarket = "TW" | "TWO";

export interface DailyBar {
  date: string; // YYYY-MM-DD
  close: string; // 十進位字串
}

export interface MonthQuotes {
  symbol: string;
  market: TwMarket;
  name: string;
  month: string; // YYYY-MM
  bars: DailyBar[];
}

export const SYMBOL_RE = /^[0-9A-Z]{4,6}$/;
export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** 民國日期 115/12/01 → 2026-12-01 */
export function rocToIso(roc: string): string | null {
  const m = /^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/.exec(roc.trim());
  if (!m) return null;
  const y = Number(m[1]) + 1911;
  return `${y}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

/** "1,234.50" → "1234.50"；無效（"--"、空白、0）回傳 null */
export function cleanPrice(v: unknown): string | null {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(s) || Number(s) <= 0) return null;
  return s;
}

function rows(data: unknown, closeIndex: number, month: string): DailyBar[] {
  if (!Array.isArray(data)) return [];
  const out: DailyBar[] = [];
  for (const r of data) {
    if (!Array.isArray(r)) continue;
    const date = rocToIso(String(r[0] ?? ""));
    const close = cleanPrice(r[closeIndex]);
    if (date && close && date.startsWith(month)) out.push({ date, close });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** 證交所 STOCK_DAY；查無資料回傳 null */
export function parseTwseMonth(json: unknown, symbol: string, month: string): MonthQuotes | null {
  const j = json as { stat?: string; title?: string; fields?: string[]; data?: unknown };
  if (!j || j.stat !== "OK" || !Array.isArray(j.data)) return null;
  const closeIndex = Math.max(0, (j.fields ?? []).indexOf("收盤價"));
  // 標題：「115年12月 0050 元大台灣50       各日成交資訊」
  const title = String(j.title ?? "");
  const after = title.split(symbol)[1] ?? "";
  const name = after.replace(/各日成交資訊/, "").trim();
  return { symbol, market: "TW", name, month, bars: rows(j.data, closeIndex || 6, month) };
}

/** 櫃買中心 tradingStock；查無資料回傳 null */
export function parseTpexMonth(json: unknown, symbol: string, month: string): MonthQuotes | null {
  const t = (json as { tables?: Array<{ subtitle?: string; data?: unknown }> })?.tables?.[0];
  if (!t || !Array.isArray(t.data) || t.data.length === 0) return null;
  // 副標題：「6488 環球晶 115年12月」
  const parts = String(t.subtitle ?? "").trim().split(/\s+/);
  const name = parts[0] === symbol ? parts.slice(1, -1).join(" ") : "";
  return { symbol, market: "TWO", name, month, bars: rows(t.data, 6, month) };
}

export function twseMonthUrl(symbol: string, month: string) {
  return `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${month.replace("-", "")}01&stockNo=${symbol}&response=json`;
}

export function tpexMonthUrl(symbol: string, month: string) {
  return `https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=${symbol}&date=${month.replace("-", "/")}/01&response=json`;
}

/** 依代號猜類型：00 開頭多為 ETF（使用者可修改） */
export function guessAssetClass(symbol: string): "etf" | "stock" {
  return symbol.startsWith("00") ? "etf" : "stock";
}
