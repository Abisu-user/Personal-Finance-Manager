/**
 * 台股月行情轉接（與框架無關）：Next.js Route Handler（Vercel）與 Cloudflare Worker 共用。
 * GET /api/market/month?symbol=0050&month=2026-12[&market=TW|TWO]
 * 只轉送證交所／櫃買中心的公開收盤資料，不接收也不回傳任何使用者財務資料。
 */
import { MONTH_RE, SYMBOL_RE, parseTpexMonth, parseTwseMonth, tpexMonthUrl, twseMonthUrl, type MonthQuotes, type TwMarket } from "@/lib/market/parse";

const UA = "Mozilla/5.0 (compatible; PersonalFinanceManager/1.0)";

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!res.ok) throw new Error(`上游回應 ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("上游回應格式錯誤");
  }
}

/** 先查上市，再查上櫃（或依提示的市場）。查無資料回傳 null；上游失敗會丟出錯誤（不會被快取）。 */
export async function fetchMonthUncached(symbol: string, month: string, hint: TwMarket | null): Promise<MonthQuotes | null> {
  const order: TwMarket[] = hint === "TWO" ? ["TWO", "TW"] : ["TW", "TWO"];
  for (const m of order) {
    const json = await getJson(m === "TW" ? twseMonthUrl(symbol, month) : tpexMonthUrl(symbol, month));
    const r = m === "TW" ? parseTwseMonth(json, symbol, month) : parseTpexMonth(json, symbol, month);
    if (r) return r;
  }
  return null;
}

/** 台北時間的本月（YYYY-MM） */
export const currentMonthTpe = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);

export interface MonthFetchers {
  /** 已結束的月份（資料不會再變，可長時間快取） */
  past: (symbol: string, month: string, hint: TwMarket | null) => Promise<MonthQuotes | null>;
  /** 本月（收盤後才有新資料，短時間快取） */
  current: (symbol: string, month: string, hint: TwMarket | null) => Promise<MonthQuotes | null>;
}

export async function handleMarketMonth(request: Request, fetchers: MonthFetchers): Promise<Response> {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "").trim().toUpperCase();
  const month = url.searchParams.get("month") ?? "";
  const m = url.searchParams.get("market");
  const hint: TwMarket | null = m === "TW" || m === "TWO" ? m : null;

  const mm = MONTH_RE.exec(month);
  if (!SYMBOL_RE.test(symbol) || !mm) return Response.json({ error: "參數錯誤" }, { status: 400 });
  const nowTpe = currentMonthTpe();
  if (month > nowTpe || month < "1999-01") return Response.json({ error: "月份超出範圍" }, { status: 400 });

  try {
    const data = month === nowTpe ? await fetchers.current(symbol, month, hint) : await fetchers.past(symbol, month, hint);
    if (!data) return Response.json({ error: "查無此代號或該月沒有成交資料" }, { status: 404 });
    return Response.json(data);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "行情來源暫時無法連線" }, { status: 502 });
  }
}
