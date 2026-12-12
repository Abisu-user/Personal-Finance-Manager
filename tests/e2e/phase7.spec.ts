import { expect, test } from "@playwright/test";

/** Phase 7 iPhone 捷徑：管理頁（未登入提示）、教學、離線預填記帳、API 錯誤回應。不連到雲端資料庫。 */
test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
});

test("捷徑頁與教學：未登入時說明需要登入，教學顯示本站網址", async ({ page }) => {
  await page.goto("/more");
  await page.getByRole("link", { name: "iPhone 捷徑" }).click();
  await expect(page.getByRole("heading", { name: "iPhone 捷徑" })).toBeVisible();
  await expect(page.getByText("捷徑記帳需要登入並開啟雲端同步")).toBeVisible();
  await expect(page.getByRole("button", { name: "建立 Token" })).toHaveCount(0);

  await page.getByRole("link", { name: "看設定教學" }).click();
  await expect(page.getByRole("heading", { name: "捷徑設定教學" })).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(page.getByText(`${origin}/api/v1/shortcuts/transactions`, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "第 8 步 敲背面三下啟動" })).toContainText("背面輕點");
});

test("離線捷徑：開啟預先填好的記帳頁，確認後儲存", async ({ page }) => {
  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "現金", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("錢包");
  await dialog.getByLabel("初始餘額", { exact: true }).fill("1000");
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「錢包」")).toBeVisible();

  await page.goto(`/add?quick=1&amount=${encodeURIComponent("1,200")}&category=${encodeURIComponent("餐飲")}&title=${encodeURIComponent("便當")}`);
  await expect(page.getByLabel("金額")).toHaveValue("1200");
  await expect(page.getByRole("radio", { name: "餐飲" })).toBeChecked();
  await expect(page.getByLabel("名稱")).toHaveValue("便當");
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已記帳")).toBeVisible();
  await page.goto("/transactions");
  await expect(page.getByRole("button", { name: /便當/ })).toBeVisible();

  // 找不到的分類：不會出錯，沿用平常的預設分類，使用者可再改
  await page.goto(`/add?quick=1&amount=50&category=${encodeURIComponent("不存在")}`);
  await expect(page.getByLabel("金額")).toHaveValue("50");
  await expect(page.getByLabel("名稱")).toHaveValue("");
});

test("捷徑 API：缺少 Token 與格式錯誤回傳中文錯誤", async ({ request }) => {
  let r = await request.post("/api/v1/shortcuts/transactions", { data: { amount: 120, category: "餐飲", externalId: "e2e-1" } });
  expect(r.status()).toBe(401);
  const j = await r.json();
  expect(j).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  expect(j.message).toContain("缺少 Token");
  expect(r.headers()["cache-control"]).toContain("no-store");

  r = await request.post("/api/v1/shortcuts/transactions", { headers: { Authorization: "Bearer x", "Content-Type": "application/json" }, data: "{oops" });
  expect(r.status()).toBe(400);
  expect((await r.json()).error.code).toBe("invalid_json");

  r = await request.post("/api/v1/shortcuts/transactions", { headers: { Authorization: "Bearer x" }, data: { amount: 0, externalId: "x" } });
  expect((await r.json()).error.code).toBe("invalid_amount");

  r = await request.get("/api/v1/shortcuts/categories");
  expect(r.status()).toBe(401);
});
