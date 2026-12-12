import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

/** Phase 8 資料管理：完整備份下載、CSV 匯出與匯入（含重複檢查）、覆蓋還原與復原、錯誤檔案。 */
test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
});

async function setup(page: Page) {
  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "現金", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("錢包");
  await dialog.getByLabel("初始餘額", { exact: true }).fill("1000");
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「錢包」")).toBeVisible();
  await page.goto(`/add?quick=1&amount=120&category=${encodeURIComponent("餐飲")}&title=${encodeURIComponent("便當")}`);
  await expect(page.getByLabel("金額")).toHaveValue("120");
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已記帳")).toBeVisible();
}

const CSV = ["交易日期,摘要,支出金額,存入金額", "2026/12/01,咖啡,65,", "2026/12/02,獎金,,3000", "2026/13/01,錯日期,10,"].join("\r\n");

test("備份、CSV 匯出匯入、覆蓋還原與復原", async ({ page }) => {
  await setup(page);

  // 完整備份
  await page.goto("/more");
  await page.getByRole("link", { name: /備份與資料/ }).click();
  await expect(page.getByRole("heading", { name: "備份與資料" })).toBeVisible();
  await expect(page.getByText("從未備份")).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "下載完整備份" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^pfm-backup-\d{8}-\d{4}\.json$/);
  const backupPath = test.info().outputPath("backup.json");
  await dl.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, "utf8"));
  expect(backup).toMatchObject({ format: "pfm-backup", schemaVersion: 1 });
  expect(backup.data.transactions).toHaveLength(1);
  await expect(page.getByText("從未備份")).toHaveCount(0);

  // CSV 匯出
  const [csvDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "匯出交易" }).click()]);
  const csvPath = test.info().outputPath("tx.csv");
  await csvDl.saveAs(csvPath);
  const exported = await readFile(csvPath, "utf8");
  expect(exported.charCodeAt(0)).toBe(0xfeff);
  expect(exported).toContain("支出,便當,120,TWD,錢包,,餐飲");

  // CSV 匯入：自動對應欄位、預覽錯誤、匯入
  await page.getByRole("link", { name: /匯入 CSV/ }).click();
  await page.getByLabel("選擇 CSV 檔").setInputFiles({ name: "bank.csv", mimeType: "text/csv", buffer: Buffer.from(CSV, "utf8") });
  await expect(page.getByLabel("支出金額")).toHaveValue("2");
  const preview = page.getByRole("region", { name: "匯入預覽" });
  await expect(preview).toContainText("日期無法辨識：「2026/13/01」");
  await page.getByRole("button", { name: "匯入 2 筆" }).click();
  await expect(page.getByRole("status")).toContainText("已匯入 2 筆交易");

  // 同一個檔案再匯入：全部判定為已匯入過
  await page.getByLabel("選擇 CSV 檔").setInputFiles({ name: "bank.csv", mimeType: "text/csv", buffer: Buffer.from(CSV, "utf8") });
  await expect(page.getByRole("button", { name: "沒有可匯入的資料" })).toBeDisabled();
  await page.goto("/transactions");
  await expect(page.getByRole("button", { name: /獎金/ })).toBeVisible();

  // 覆蓋還原：回到備份時的狀態
  await page.goto("/more/data");
  await page.getByLabel("選擇備份檔").setInputFiles(backupPath);
  const sheet = page.getByRole("dialog", { name: "還原預覽" });
  await expect(sheet).toContainText("交易 1");
  await sheet.getByRole("radio", { name: /覆蓋/ }).click();
  await expect(sheet).toContainText("備份中沒有、標記為刪除：2 筆");
  await sheet.getByRole("button", { name: "覆蓋還原" }).click();
  await page.getByRole("dialog", { name: "確定要覆蓋還原？" }).getByRole("button", { name: "覆蓋還原" }).click();
  await expect(page.getByText(/已覆蓋還原/)).toBeVisible();
  await page.goto("/transactions");
  await expect(page.getByRole("button", { name: /便當/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /獎金/ })).toHaveCount(0);

  // 復原到還原前
  await page.goto("/more/data");
  await page.getByRole("button", { name: "復原到還原前" }).click();
  await page.getByRole("dialog", { name: "復原到還原前？" }).getByRole("button", { name: "復原" }).click();
  await expect(page.getByText(/已復原/)).toBeVisible();
  await page.goto("/transactions");
  await expect(page.getByRole("button", { name: /獎金/ })).toBeVisible();
});

test("錯誤的備份檔：說明原因且不寫入", async ({ page }) => {
  await page.goto("/more/data");
  await page.getByLabel("選擇備份檔").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from('{"hello":1}') });
  const sheet = page.getByRole("dialog", { name: "無法使用這個備份檔" });
  await expect(sheet).toContainText("這不是本 App 的備份檔");
  await expect(sheet).toContainText("沒有寫入任何資料");
});

test("財務分析：收支、占比點選查看交易、資產、月報與年報", async ({ page }) => {
  await setup(page); // 錢包 1000、便當 120（餐飲）
  await page.goto(`/add?quick=1&type=income&amount=30000&category=${encodeURIComponent("薪資")}&title=${encodeURIComponent("十二月薪水")}`);
  await expect(page.getByLabel("金額")).toHaveValue("30000");
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已記帳")).toBeVisible();
  await page.goto(`/add?quick=1&amount=80&category=${encodeURIComponent("交通")}&title=${encodeURIComponent("捷運")}`);
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已記帳")).toBeVisible();

  await page.goto("/");
  await page.getByRole("link", { name: "分析", exact: true }).click();
  await expect(page.getByRole("heading", { name: "財務分析" })).toBeVisible();
  const overview = page.getByRole("region", { name: "收支概況" });
  await expect(overview).toContainText("30,000");
  await expect(overview).toContainText("200");

  // 支出占比：點「餐飲」看到對應交易
  const shares = page.getByRole("region", { name: "支出占比" });
  await expect(shares.getByRole("link", { name: /餐飲.*60%/ })).toBeVisible();
  await shares.getByRole("link", { name: /^餐飲/ }).click();
  await expect(page).toHaveURL(/\/transactions\?/);
  await expect(page.getByRole("button", { name: /便當/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /捷運/ })).toHaveCount(0);

  // 收支趨勢：點長條顯示當日數值與查看交易
  await page.goto("/analysis");
  const trend = page.getByRole("region", { name: "收支趨勢" });
  await trend.getByRole("button", { name: /支出 \$200/ }).click();
  await expect(trend.getByRole("link", { name: "查看交易" })).toBeVisible();

  // 資產
  await page.getByRole("tab", { name: "資產" }).click();
  await expect(page.getByRole("region", { name: "資產總覽" })).toContainText("30,800");
  await expect(page.getByRole("region", { name: "資產配置" })).toContainText("現金");

  // 投資：沒有紀錄時的說明
  await page.getByRole("tab", { name: "投資" }).click();
  await expect(page.getByText("還沒有投資紀錄")).toBeVisible();

  // 月報與年報
  await page.getByRole("tab", { name: "報表" }).click();
  await expect(page.getByRole("region", { name: /月收支$/ })).toContainText("30,000");
  await expect(page.getByRole("region", { name: "最大筆支出" })).toContainText("便當");
  await page.getByRole("radio", { name: "年報" }).click();
  await expect(page.getByRole("region", { name: /年收支$/ })).toContainText("29,800");
  await page.getByRole("button", { name: "上一期" }).click();
  await expect(page.getByRole("region", { name: "支出分類" })).toContainText("這一年沒有支出");
});
