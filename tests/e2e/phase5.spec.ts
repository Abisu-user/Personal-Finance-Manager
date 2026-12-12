import { expect, test, type Page } from "@playwright/test";
import { mockMarket } from "./market-mock";

/** Phase 5 投資管理：台股／ETF 買賣、股息、手動價格、定期定額、支出轉買入。只用本機測試資料。 */
test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
  // 不連外部行情：查無價格（以手動價格為準）
  await mockMarket(page);
});

const rowButton = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}(?! [上下]移)`) });

async function createBank(page: Page, balance = "100000") {
  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "銀行帳戶", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("銀行");
  await dialog.getByLabel("初始餘額", { exact: true }).fill(balance);
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「銀行」")).toBeVisible();
}

async function createAsset(page: Page, symbol: string, name: string) {
  await page.goto("/investments");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const d = page.getByRole("dialog", { name: "新增股票／ETF" });
  await d.getByLabel("代號").fill(symbol);
  await d.getByLabel("名稱").fill(name);
  await d.getByRole("button", { name: "新增", exact: true }).click();
  await expect(page).toHaveURL(/\/investments\/asset\?id=/);
  await expect(page.getByRole("heading", { name: `${symbol} ${name}` })).toBeVisible();
}

async function expectBalance(page: Page, name: string, value: string) {
  await page.goto("/more/accounts");
  await expect.poll(async () => (await rowButton(page, name).innerText()).split("\n").pop()!.trim()).toBe(value);
}

test("投資：金額買入 → 賣出 → 股息 → 手動價格 → 淨資產", async ({ page }) => {
  await createBank(page);
  await createAsset(page, "0050", "元大台灣50");
  const url = page.url();

  // 用投入金額買入：10,000 ÷ 100 = 100 股，手續費 14（0.1425%，捨去）
  await page.getByRole("button", { name: "買入", exact: true }).click();
  let d = page.getByRole("dialog", { name: "新增投資交易" });
  await d.getByRole("button", { name: "輸入投入金額" }).click();
  await d.getByLabel("投入金額").fill("10000");
  await d.getByLabel("成交價格").fill("100");
  await expect(d).toContainText("可買 100 股（零股）");
  await expect(d.getByLabel("手續費")).toHaveValue("14");
  await expect(d).toContainText("$10,014");
  await d.getByRole("button", { name: "記錄買入" }).click();
  await expect(page.getByText("已記錄買入")).toBeVisible();
  const status = page.getByRole("region", { name: "持有狀況" });
  await expect(status).toContainText("100 股");
  await expect(status).toContainText("100.14");

  // 不能賣超
  await page.getByRole("button", { name: "賣出", exact: true }).click();
  d = page.getByRole("dialog", { name: "新增投資交易" });
  await d.getByLabel("股數").fill("101");
  await d.getByLabel("成交價格").fill("120");
  await d.getByRole("button", { name: "記錄賣出" }).click();
  await expect(d).toContainText("超過持有數量");

  // 賣出 40 股 @120：手續費 6、證交稅（ETF 0.1%）4，已實現 ≈ 784
  await d.getByLabel("股數").fill("40");
  await expect(d.getByLabel("手續費")).toHaveValue("6");
  await expect(d.getByLabel("稅費")).toHaveValue("4");
  await expect(d).toContainText("$4,790");
  await expect(d).toContainText("+$784");
  await d.getByRole("button", { name: "記錄賣出" }).click();
  await expect(page.getByText("已記錄賣出")).toBeVisible();
  await expect(status).toContainText("60 股");
  await expect(status).toContainText("+$784");

  // 股息：每股 1.5 × 自動帶入持股 60 = 90
  await page.getByRole("button", { name: "股息", exact: true }).click();
  d = page.getByRole("dialog", { name: "新增投資交易" });
  await d.getByLabel("每股配息").fill("1.5");
  await expect(d.getByLabel("持有股數")).toHaveValue("60");
  await expect(d.getByLabel("配息總額")).toHaveValue("90");
  await d.getByRole("button", { name: "記錄股息" }).click();
  await expect(page.getByText("已記錄股息")).toBeVisible();

  // 手動價格 130 → 市值 7,800
  await page.getByRole("button", { name: /最新價格/ }).click();
  d = page.getByRole("dialog", { name: "更新價格" });
  await d.getByLabel("價格", { exact: true }).fill("130");
  await d.getByRole("button", { name: "儲存" }).click();
  await expect(status).toContainText("$7,800");

  // 現金：100000 − 10014 + 4790 + 90
  await expectBalance(page, "銀行", "$94,866");

  // 首頁：股息算收入、買賣不算支出；總資產含投資市值
  await page.goto("/");
  await expect(page.getByRole("region", { name: "本月收支" })).toContainText("$90");
  await expect(page.getByRole("region", { name: "本月收支" })).toContainText("支出$0");
  await expect(page.getByRole("region", { name: "資產負債" })).toContainText("$102,666");
  await expect(page.getByText("總資產含投資市值")).toContainText("$7,800");

  // 投資總覽
  await page.goto("/investments");
  const overview = page.getByRole("region", { name: "投資總覽" });
  await expect(overview).toContainText("$7,800");
  await expect(page.getByRole("link", { name: "0050 元大台灣50" })).toContainText("60 股");

  // 一般交易頁：投資交易不能直接刪，要到投資頁
  await page.goto("/transactions");
  await page.getByRole("button", { name: /買入 0050/ }).first().click();
  await expect(page.getByRole("link", { name: "到投資頁修改或刪除" })).toBeVisible();
  await expect(page.getByRole("button", { name: "刪除交易" })).toHaveCount(0);

  // 刪除賣出：持股回到 100 股，現金跟著扣回
  await page.goto(url);
  await page.getByRole("button", { name: /^\d{4}-\d{2}-\d{2} 賣出$/ }).click();
  await page.getByRole("dialog", { name: "投資交易" }).getByRole("button", { name: "刪除" }).click();
  await page.getByRole("dialog", { name: "刪除投資交易？" }).getByRole("button", { name: "刪除" }).click();
  await expect(status).toContainText("100 股");
  await expectBalance(page, "銀行", "$90,076");
});

test("定期定額：到期跳出確認，填實際成交後記為買入", async ({ page }) => {
  await createBank(page);
  await createAsset(page, "0050", "元大台灣50");

  await page.goto("/more/recurring");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const d = page.getByRole("dialog", { name: "新增重複交易" });
  await d.getByRole("tab", { name: "定期定額" }).click();
  await expect(d.getByText("到期自動記帳")).toHaveCount(0);
  await d.getByLabel("股票").selectOption({ label: "0050 元大台灣50" });
  await d.getByPlaceholder("0").fill("4993");
  await d.getByLabel("扣款帳戶").selectOption({ label: "銀行" });
  await d.getByRole("button", { name: "建立" }).click();
  await expect(page.getByText("已建立重複交易").last()).toBeVisible();
  await expect(page.getByText("0050 定期定額").first()).toBeVisible();

  // 到其他頁面：自動跳出到期確認
  await page.goto("/transactions");
  const prompt = page.getByRole("dialog", { name: "今天要記帳嗎？" });
  const item = prompt.getByRole("listitem", { name: "0050 定期定額 到期確認" });
  await expect(item).toContainText("定期定額 4993");
  await item.getByRole("button", { name: "填成交" }).click();
  const fill = page.getByRole("dialog", { name: "確認定期定額：0050 定期定額" });
  await expect(fill.getByLabel("投入金額")).toHaveValue("4993");
  await fill.getByLabel("成交價格").fill("200");
  await expect(fill).toContainText("可買 24 股（零股）");
  await expect(fill.getByLabel("手續費")).toHaveValue("6");
  await fill.getByRole("button", { name: "確認買入" }).click();
  await expect(page.getByText("已記錄買入")).toBeVisible();
  await expect(prompt).toHaveCount(0);

  // 收支不計入；持股增加
  await expect(page.getByText("支出 $0")).toBeVisible();
  await page.goto("/investments");
  await expect(page.getByRole("link", { name: "0050 元大台灣50" })).toContainText("24 股");
  await expectBalance(page, "銀行", "$95,194");
});

test("把記成支出的股票轉成投資買入", async ({ page }) => {
  await createBank(page);
  await createAsset(page, "0056", "元大高股息");

  await page.goto("/add");
  await page.getByLabel("金額").fill("4993");
  await page.getByRole("radio", { name: "購物" }).click();
  await page.locator("select").first().selectOption({ label: "銀行" });
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/transactions");
  await expect(page.getByText("支出 $4,993")).toBeVisible();
  await page.getByRole("button", { name: /購物/ }).first().click();
  await page.getByRole("button", { name: /轉成投資買入/ }).click();
  const d = page.getByRole("dialog", { name: "轉成投資買入" });
  await d.getByLabel("股票").selectOption({ label: "0056 元大高股息" });
  await expect(d.getByLabel("投入金額")).toHaveValue("4993");
  await d.getByLabel("成交價格").fill("38");
  await expect(d).toContainText("可買 131 股（零股）");
  await d.getByRole("button", { name: "轉成買入" }).click();
  await expect(page.getByText("已記錄買入")).toBeVisible();
  await expect(page.getByText("支出 $0")).toBeVisible();
  await page.goto("/investments");
  await expect(page.getByRole("link", { name: "0056 元大高股息" })).toContainText("131 股");
});
