import { cacheLife } from "next/cache";
import { parseTpexMonth, parseTwseMonth, tpexMonthUrl, twseMonthUrl, type MonthQuotes, type TwMarket } from "@/lib/market/parse";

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
async function fetchMonthUncached(symbol: string, month: string, hint: TwMarket | null): Promise<MonthQuotes | null> {
  const order: TwMarket[] = hint === "TWO" ? ["TWO", "TW"] : ["TW", "TWO"];
  for (const m of order) {
    const json = await getJson(m === "TW" ? twseMonthUrl(symbol, month) : tpexMonthUrl(symbol, month));
    const r = m === "TW" ? parseTwseMonth(json, symbol, month) : parseTpexMonth(json, symbol, month);
    if (r) return r;
  }
  return null;
}

/** 已結束的月份：資料不會再變，長時間快取（所有使用者共用） */
export async function fetchPastMonth(symbol: string, month: string, hint: TwMarket | null) {
  "use cache";
  cacheLife({ stale: 86400, revalidate: 30 * 86400, expire: 60 * 86400 });
  return fetchMonthUncached(symbol, month, hint);
}

/** 本月：收盤後才會有新資料，快取 30 分鐘 */
export async function fetchCurrentMonth(symbol: string, month: string, hint: TwMarket | null) {
  "use cache";
  cacheLife({ stale: 300, revalidate: 1800, expire: 86400 });
  return fetchMonthUncached(symbol, month, hint);
}
