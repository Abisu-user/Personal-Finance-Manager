import { cacheLife } from "next/cache";
import { fetchMonthUncached } from "@/lib/market/month-api";
import type { TwMarket } from "@/lib/market/parse";

/** Next.js（Vercel）伺服器端快取。Cloudflare 版的快取在 cloudflare/worker.ts。 */

/** 已結束的月份：資料不會再變，長時間快取 */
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
