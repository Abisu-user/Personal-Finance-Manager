import { expect, test } from "@playwright/test";

/** 帳號流程只測未登入的部分：不建立真實帳號、不送出真實登入（登入 API 以假回應取代） */
test.beforeEach(() => test.skip(test.info().project.name !== "w390", "只在 390px 跑流程測試"));

test("未登入先顯示登入畫面；可切換註冊、忘記密碼；選擇暫不登入後進入首頁", async ({ page }) => {
  const rpc: string[] = [];
  page.on("request", (r) => r.url().includes("/rest/v1/") && rpc.push(r.url()));

  await page.goto("/transactions");
  await expect(page.getByRole("heading", { name: "Personal Finance" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "登入" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "主要導覽" })).toHaveCount(0);

  await page.getByRole("button", { name: "還沒有帳號？建立新帳號" }).click();
  await expect(page.getByRole("button", { name: "註冊" })).toBeVisible();
  await page.getByRole("button", { name: "已有帳號？登入" }).click();
  await page.getByRole("button", { name: "忘記密碼？" }).click();
  await expect(page.getByRole("button", { name: "寄送重設密碼信" })).toBeVisible();
  await page.getByRole("button", { name: "返回登入" }).click();

  await page.getByRole("button", { name: "暫不登入，只在這台裝置使用" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("navigation", { name: "主要導覽" })).toBeVisible();

  // 重新整理後仍記得選擇
  await page.reload();
  await expect(page.getByRole("navigation", { name: "主要導覽" })).toBeVisible();

  // 更多 → 帳號：可以從這裡登入
  await page.goto("/more");
  await expect(page.getByText("純本機模式（未登入）")).toBeVisible();
  await page.getByRole("link", { name: "帳號", exact: true }).click();
  await expect(page.getByRole("button", { name: "登入" })).toBeVisible();
  await expect(page.getByRole("button", { name: "忘記密碼？" })).toBeVisible();

  await page.goto("/more/sync");
  await expect(page.getByText("目前是純本機模式")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);

  // 未登入不會呼叫任何資料 API
  await page.waitForTimeout(2500);
  expect(rpc).toEqual([]);
});

test("登入失敗顯示中文錯誤", async ({ page }) => {
  await page.route("**/auth/v1/token**", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials", code: "invalid_credentials" }),
    }),
  );
  await page.goto("/");
  await page.getByLabel("電子郵件").fill("nobody@example.com");
  await page.getByLabel("密碼").fill("wrong-password");
  await page.getByRole("button", { name: "登入", exact: true }).click();
  await expect(page.getByText("電子郵件或密碼錯誤")).toBeVisible();
});

test("登入畫面在 320px 沒有水平溢出", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "登入" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});

test("用已註冊的信箱註冊 → 提示直接登入，不會誤稱已寄信", async ({ page }) => {
  await page.route("**/auth/v1/signup**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", role: "", email: "used@example.com", identities: [], user_metadata: {}, app_metadata: {}, created_at: "2026-12-12T00:00:00Z" }),
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "還沒有帳號？建立新帳號" }).click();
  await page.getByLabel("電子郵件").fill("used@example.com");
  await page.getByLabel("密碼").fill("long-enough-pw");
  await page.getByRole("button", { name: "註冊" }).click();
  await expect(page.getByText("此電子郵件已經註冊過，請直接登入")).toBeVisible();
  await expect(page.getByText("已寄出確認信")).toHaveCount(0);
});
