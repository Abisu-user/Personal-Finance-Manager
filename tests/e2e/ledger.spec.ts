import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 2 一般記帳主流程。每個測試都是全新的瀏覽器環境（獨立的 IndexedDB），
 * 只使用測試資料，不碰任何正式資料。
 */

/** 這些測試使用「暫不登入」的本機模式，不連線到雲端 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
});

async function createAccount(page: Page, opts: { type?: string; name: string; opening: string }) {
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  if (opts.type) await dialog.getByRole("button", { name: opts.type, exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill(opts.name);
  await dialog.getByLabel("初始餘額", { exact: true }).fill(opts.opening);
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText(`已建立「${opts.name}」`)).toBeVisible();
}

/** 清單列（排除同名的「上移／下移」按鈕） */
const rowButton = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}(?! [上下]移)`) });

/** 帳戶頁的餘額（等待本機資料庫查詢完成，避免讀到載入中的 $0） */
async function expectBalance(page: Page, name: string, value: string) {
  await page.goto("/more/accounts");
  await expect
    .poll(async () => (await rowButton(page, name).innerText()).split("\n").pop()!.trim())
    .toBe(value);
}

async function setupAccounts(page: Page) {
  await page.goto("/more/accounts");
  await createAccount(page, { name: "錢包", opening: "1000" });
  await createAccount(page, { type: "銀行帳戶", name: "銀行", opening: "5000" });
}

test.describe("一般記帳", () => {
  // 主流程只在 390px 執行一次；各寬度另有版面測試
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  });

  test("新增、編輯、複製、批次刪除與復原、轉帳手續費、搜尋標籤", async ({ page }) => {
    await setupAccounts(page);

    // 新增支出（含新標籤）
    await page.goto("/add");
    await page.getByLabel("金額").fill("120");
    await page.getByRole("radio", { name: "餐飲" }).click();
    await page.getByRole("button", { name: /日期、標籤與備註/ }).click();
    await page.getByRole("button", { name: "新增標籤" }).click();
    await page.getByLabel("新標籤名稱").fill("午餐會");
    await page.getByLabel("新標籤名稱").press("Enter");
    await expect(page.getByRole("button", { name: "午餐會", pressed: true })).toBeVisible();
    await page.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expectBalance(page, "錢包", "$880");

    // 編輯金額 120 → 150
    await page.goto("/transactions");
    await page.getByRole("button", { name: /餐飲/ }).first().click();
    await expect(page.getByRole("dialog", { name: "交易明細" })).toContainText("午餐會");
    await page.getByRole("button", { name: "編輯" }).click();
    await expect(page.getByRole("heading", { name: "編輯交易" })).toBeVisible();
    await expect(page.getByLabel("金額")).toHaveValue("120");
    await page.getByLabel("金額").fill("150");
    await page.getByRole("button", { name: "儲存修改" }).click();
    await expect(page.getByText("已儲存修改")).toBeVisible();
    await expectBalance(page, "錢包", "$850");

    // 複製到今天
    await page.goto("/transactions");
    await page.getByRole("button", { name: /餐飲/ }).first().click();
    await page.getByRole("button", { name: "複製到今天" }).click();
    await expect(page.getByText("已複製為今天的新交易")).toBeVisible();
    await expect(page.getByRole("button", { name: /餐飲/ })).toHaveCount(2);

    // 批次選取 → 刪除 → 復原
    await page.getByRole("button", { name: "選取", exact: true }).click();
    await page.getByRole("button", { name: /全選 2 筆/ }).click();
    await page.getByRole("button", { name: "刪除", exact: true }).click();
    await page.getByRole("dialog", { name: "刪除 2 筆交易？" }).getByRole("button", { name: "刪除" }).click();
    await expect(page.getByText("已刪除 2 筆交易")).toBeVisible();
    await expect(page.getByRole("button", { name: /餐飲/ })).toHaveCount(0);
    await page.getByRole("button", { name: "復原" }).click();
    await expect(page.getByRole("button", { name: /餐飲/ })).toHaveCount(2);

    // 轉帳：銀行 → 錢包 1000，手續費 15（本金不計收支，手續費計支出）
    await page.goto("/add");
    await page.getByRole("tab", { name: "轉帳" }).click();
    await page.getByLabel("金額").fill("1000");
    await page.getByLabel("轉出帳戶").selectOption({ label: "銀行" });
    await page.getByLabel("轉入帳戶").selectOption({ label: "錢包" });
    await page.getByLabel("手續費").fill("15");
    await page.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expectBalance(page, "錢包", "$1,700");
    await expectBalance(page, "銀行", "$3,985");

    // 本月支出＝150×2＋手續費 15
    await page.goto("/transactions");
    await expect(page.getByText("支出 $315")).toBeVisible();

    // 搜尋標籤名稱
    await page.getByPlaceholder(/搜尋/).fill("午餐會");
    await expect(page.getByText(/^2 筆/)).toBeVisible();

    // 篩選：只看轉帳
    await page.getByPlaceholder(/搜尋/).fill("");
    await page.getByRole("button", { name: "轉帳", exact: true }).click();
    await expect(page.getByText(/^1 筆/)).toBeVisible();
  });

  test("分類管理：子分類、記帳選子分類、刪除保護與重新指定", async ({ page }) => {
    await setupAccounts(page);
    await page.goto("/more/categories");
    await rowButton(page, "餐飲").click();
    await page.getByRole("button", { name: "新增子分類" }).click();
    await page.getByLabel("分類名稱").fill("早餐");
    await page.getByRole("button", { name: "新增分類" }).click();
    await expect(page.getByText("已新增「早餐」")).toBeVisible();

    await page.goto("/add");
    await page.getByLabel("金額").fill("60");
    await page.getByRole("radio", { name: "餐飲" }).click();
    await page.getByRole("button", { name: "早餐" }).click();
    await page.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);

    // 已使用的子分類：不能刪除，只能重新指定
    await page.goto("/more/categories");
    await rowButton(page, "早餐").click();
    await expect(page.getByRole("button", { name: "刪除" })).toHaveCount(0);
    await page.getByRole("button", { name: "重新指定交易" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^交通/ }).click();
    await expect(page.getByText(/已將 1 筆交易移到「交通」/)).toBeVisible();

    await page.goto("/transactions");
    await expect(page.getByRole("button", { name: /交通/ })).toHaveCount(1);
  });

  test("有交易的帳戶不能刪除", async ({ page }) => {
    await setupAccounts(page);
    await page.goto("/add");
    await page.getByLabel("金額").fill("10");
    await page.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/more/accounts");
    await rowButton(page, "錢包").click();
    await expect(page.getByText(/有 1 筆交易，不能刪除/)).toBeVisible();
    await page.getByRole("button", { name: "關閉" }).last().click();
    await rowButton(page, "銀行").click();
    await page.getByRole("dialog", { name: "編輯帳戶" }).getByRole("button", { name: "刪除" }).click();
    await page.getByRole("dialog", { name: /刪除「銀行」/ }).getByRole("button", { name: "刪除" }).click();
    await expect(page.getByText("已刪除帳戶")).toBeVisible();
    await expect(rowButton(page, "銀行")).toHaveCount(0);
  });
});

test("各頁面沒有水平溢出", async ({ page }) => {
  await page.goto("/more/accounts");
  await createAccount(page, { name: "錢包", opening: "1000" });
  for (const path of ["/", "/transactions", "/add", "/investments", "/investments/asset", "/more/shortcuts", "/more/shortcuts/guide", "/more", "/more/accounts", "/more/cards", "/more/recurring", "/more/installments", "/more/categories", "/more/tags", "/more/settings", "/more/account", "/more/sync", "/more/data", "/more/data/import", "/analysis"]) {
    await page.goto(path);
    await page.locator("main h1, main [role=tablist]").first().waitFor();
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: main.scrollWidth - main.clientWidth,
      };
    });
    expect(overflow, path).toEqual({ doc: 0, main: 0 });
  }

  // 篩選面板（含自訂日期區間）
  await page.goto("/transactions");
  await page.getByRole("button", { name: /篩選與排序/ }).click();
  const dialog = page.getByRole("dialog", { name: "篩選與排序" });
  await dialog.getByRole("checkbox").check();
  const sheetOverflow = await dialog.evaluate((el) => {
    const panel = el.lastElementChild as HTMLElement;
    return panel.scrollWidth - panel.clientWidth;
  });
  expect(sheetOverflow, "篩選面板").toBe(0);
  for (const input of await dialog.locator("input").all()) {
    const box = (await input.boundingBox())!;
    expect(box.x + box.width, "篩選面板欄位超出畫面").toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});
