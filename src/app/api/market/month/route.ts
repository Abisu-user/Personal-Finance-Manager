import { fetchCurrentMonth, fetchPastMonth } from "@/lib/market/server";
import { MONTH_RE, SYMBOL_RE, type TwMarket } from "@/lib/market/parse";

/**
 * 台股月行情轉接：GET /api/market/month?symbol=0050&month=2026-12[&market=TW|TWO]
 * 只轉送證交所／櫃買中心的公開收盤資料，不接收也不回傳任何使用者財務資料。
 * 伺服器端快取：已結束的月份 30 天，本月 30 分鐘。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "").trim().toUpperCase();
  const month = url.searchParams.get("month") ?? "";
  const m = url.searchParams.get("market");
  const hint: TwMarket | null = m === "TW" || m === "TWO" ? m : null;

  const mm = MONTH_RE.exec(month);
  if (!SYMBOL_RE.test(symbol) || !mm) return Response.json({ error: "參數錯誤" }, { status: 400 });
  // 台北時間的本月
  const nowTpe = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
  if (month > nowTpe || month < "1999-01") return Response.json({ error: "月份超出範圍" }, { status: 400 });

  try {
    const data = month === nowTpe ? await fetchCurrentMonth(symbol, month, hint) : await fetchPastMonth(symbol, month, hint);
    if (!data) return Response.json({ error: "查無此代號或該月沒有成交資料" }, { status: 404 });
    return Response.json(data);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "行情來源暫時無法連線" }, { status: 502 });
  }
}
