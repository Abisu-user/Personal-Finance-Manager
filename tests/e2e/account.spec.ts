import { expect, test } from "@playwright/test";

test.beforeEach(() => test.skip(test.info().project.name !== "w390", "只在 390px 跑流程測試"));

test("未登入：帳號頁顯示登入表單，同步中心提示先登入，資料不會上傳", async ({ page }) => {
  const rpc: string[] = [];
  page.on("request", (r) => r.url().includes("/rest/v1/rpc/") && rpc.push(r.url()));

  await page.goto("/more");
  await expect(page.getByText("純本機模式（未登入）")).toBeVisible();
  await page.getByRole("link", { name: "帳號" }).click();
  await expect(page.getByRole("button", { name: "登入" })).toBeVisible();
  await page.getByRole("button", { name: "建立新帳號" }).click();
  await expect(page.getByRole("button", { name: "註冊" })).toBeVisible();
  await page.getByRole("button", { name: "忘記密碼" }).click();
  await expect(page.getByRole("button", { name: "寄送重設密碼信" })).toBeVisible();

  await page.goto("/more/sync");
  await expect(page.getByText("目前是純本機模式")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);

  // 本機記帳後也不會呼叫同步 API
  await page.goto("/more");
  await page.waitForTimeout(2500);
  expect(rpc).toEqual([]);
});

test("登入失敗顯示中文錯誤", async ({ page }) => {
  await page.route("**/auth/v1/token**", (route) =>
    route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials", code: "invalid_credentials" }) }),
  );
  await page.goto("/more/account");
  await page.getByLabel("電子郵件").fill("nobody@example.com");
  await page.getByLabel("密碼").fill("wrong-password");
  await page.getByRole("button", { name: "登入" }).click();
  await expect(page.getByText("電子郵件或密碼錯誤")).toBeVisible();
});
