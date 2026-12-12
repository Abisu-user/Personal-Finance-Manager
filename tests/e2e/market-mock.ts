import type { Page } from "@playwright/test";

/**
 * 測試不連到真正的證交所／櫃買中心：攔截本站行情轉接 API，並封鎖直接連線。
 * prices：代號 → 收盤價（每個月 1 日一筆）；未列出的代號回 404。
 */
export async function mockMarket(page: Page, state: { prices?: Record<string, { name: string; close: string }>; fail?: boolean } = {}) {
  await page.route("**/api/market/month**", async (route) => {
    const u = new URL(route.request().url());
    const symbol = u.searchParams.get("symbol") ?? "";
    const month = u.searchParams.get("month") ?? "";
    if (state.fail) return route.fulfill({ status: 502, json: { error: "行情來源暫時無法連線" } });
    const p = state.prices?.[symbol];
    if (!p) return route.fulfill({ status: 404, json: { error: "查無此代號" } });
    return route.fulfill({ json: { symbol, market: "TW", name: p.name, month, bars: [{ date: `${month}-01`, close: p.close }] } });
  });
  await page.route(/https:\/\/(www\.twse\.com\.tw|www\.tpex\.org\.tw|openapi\.twse\.com\.tw)\//, (route) => route.abort());
  return state;
}
