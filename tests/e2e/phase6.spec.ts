import { expect, test, type Page } from "@playwright/test";
import { mockMarket } from "./market-mock";

/** Phase 6 行情與歷史：代號查詢、收盤價自動更新、失敗保留價格、走勢圖。行情來源以假資料代替。 */
test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
});

function monthsAgo(n: number) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

async function createBank(page: Page, openingDate: string) {
  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "銀行帳戶", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("銀行");
  await dialog.getByLabel("初始餘額", { exact: true }).fill("100000");
  await dialog.locator('input[type="date"]').fill(openingDate);
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「銀行」")).toBeVisible();
}

test("代號查詢 → 買入 → 自動收盤價 → 走勢圖 → 更新失敗保留價格", async ({ page }) => {
  const market = await mockMarket(page, { prices: { "0050": { name: "元大台灣50", close: "100" } } });
  await createBank(page, monthsAgo(2));

  // 輸入代號後自動帶入名稱與類型
  await page.goto("/investments");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const d = page.getByRole("dialog", { name: "新增股票／ETF" });
  await d.getByLabel("代號").fill("9999");
  await d.getByLabel("代號").press("Enter");
  await expect(d).toContainText("查不到這個代號");
  await d.getByLabel("代號").fill("0050");
  await d.getByLabel("代號").press("Enter");
  await expect(d.getByLabel("名稱")).toHaveValue("元大台灣50");
  await expect(d).toContainText("上市・元大台灣50");
  await expect(d.getByRole("button", { name: "ETF（稅 0.1%）" })).toHaveAttribute("aria-pressed", "true");
  await d.getByRole("button", { name: "新增", exact: true }).click();
  await expect(page.getByRole("heading", { name: "0050 元大台灣50" })).toBeVisible();

  // 一個月前買入 1000 股 @90（手續費 128）
  await page.getByRole("button", { name: "買入", exact: true }).click();
  const t = page.getByRole("dialog", { name: "新增投資交易" });
  await t.getByLabel("日期").fill(monthsAgo(1));
  await t.getByLabel("股數").fill("1000");
  await t.getByLabel("成交價格").fill("90");
  await t.getByRole("button", { name: "記錄買入" }).click();
  await expect(page.getByText("已記錄買入")).toBeVisible();

  // 自動取得收盤價 100 → 市值 100,000
  await expect(page.getByRole("button", { name: /最新價格/ })).toContainText("證交所收盤價", { timeout: 15_000 });
  await page.goto("/investments");
  const overview = page.getByRole("region", { name: "投資總覽" });
  await expect(overview).toContainText("$100,000");
  await expect(page.getByText(/證交所收盤價・\d{4}-\d{2}-01/)).toBeVisible();

  // 走勢圖：期間切換、虛線為持有成本
  const trend = page.getByRole("region", { name: "投資走勢" });
  await expect(trend.getByRole("img", { name: /投資市值走勢/ })).toBeVisible();
  await trend.getByRole("button", { name: "1 年" }).click();
  await expect(trend.getByRole("button", { name: "1 年" })).toHaveAttribute("aria-pressed", "true");
  await expect(trend).toContainText("持有成本 $90,128");

  // 首頁淨資產走勢：現金 9,872 ＋ 市值 100,000
  await page.goto("/");
  const nw = page.getByRole("region", { name: "淨資產走勢" });
  await expect(nw).toContainText("$109,872");

  // 行情來源失敗：保留最後價格
  market.fail = true;
  await page.goto("/investments");
  await page.getByRole("button", { name: "更新價格" }).click();
  await expect(page.getByText("0050 更新失敗，已保留最後的價格")).toBeVisible();
  await expect(overview).toContainText("$100,000");
});
