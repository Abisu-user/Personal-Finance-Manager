import { handleMarketMonth } from "@/lib/market/month-api";
import { fetchCurrentMonth, fetchPastMonth } from "@/lib/market/server";

/**
 * 台股月行情轉接：GET /api/market/month?symbol=0050&month=2026-12[&market=TW|TWO]
 * 伺服器端快取：已結束的月份 30 天，本月 30 分鐘。規格見 src/lib/market/month-api.ts（Cloudflare Worker 共用）。
 */
export function GET(request: Request) {
  return handleMarketMonth(request, { past: fetchPastMonth, current: fetchCurrentMonth });
}
