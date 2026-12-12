import { expect, test, type Page } from "@playwright/test";

/** Phase 4 進階記帳：信用卡帳單、退款、繳卡費、餘額調整。只用本機測試資料。 */
test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "w390", "只在 w390 執行");
  await page.addInitScript(() => localStorage.setItem("pfm-guest-mode", "1"));
});

const rowButton = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}(?! [上下]移)`) });

async function expectBalance(page: Page, name: string, value: string) {
  await page.goto("/more/accounts");
  await expect.poll(async () => (await rowButton(page, name).innerText()).split("\n").pop()!.trim()).toBe(value);
}

test("信用卡：刷卡 → 退款 → 帳單 → 繳卡費 → 餘額調整", async ({ page }) => {
  // 結帳日設為今天（台北），今天的消費就屬於「上期帳單」
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
  const day = String(Number(today.slice(8, 10)));

  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "銀行帳戶", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("銀行");
  await dialog.getByLabel("初始餘額", { exact: true }).fill("50000");
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「銀行」")).toBeVisible();

  await page.getByRole("button", { name: "新增", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: "信用卡", exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill("測試卡");
  await dialog.getByLabel("信用額度").fill("20000");
  await dialog.getByLabel("結帳日").fill(day);
  await dialog.getByLabel("繳款截止日").fill("28");
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText("已建立「測試卡」")).toBeVisible();

  // 刷卡 3000
  await page.goto("/add");
  await page.getByLabel("金額").fill("3000");
  await page.getByRole("radio", { name: "購物" }).click();
  await page.locator("select").first().selectOption({ label: "測試卡" });
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  // 退款 500：沖銷支出，不算收入
  await page.goto("/transactions");
  await page.getByRole("button", { name: /購物/ }).first().click();
  await page.getByRole("button", { name: "退款" }).click();
  const refund = page.getByRole("dialog", { name: "退款" });
  await expect(refund).toContainText("$3,000");
  await refund.getByLabel("退款金額").fill("500");
  await refund.getByRole("button", { name: "確認退款" }).click();
  await expect(page.getByText("已記錄退款")).toBeVisible();
  await expect(page.getByText("支出 $2,500")).toBeVisible();
  await expect(page.getByText("收入 $0")).toBeVisible();

  // 帳單：本期應繳 2500，可用額度 17500
  await page.goto("/more/cards");
  const card = page.getByRole("region", { name: "測試卡" });
  await expect(card).toContainText("$2,500");
  await expect(card).toContainText("可用額度 $17,500");

  // 繳卡費：自動帶入未繳金額與轉入帳戶
  await card.getByRole("link", { name: "繳卡費" }).click();
  await expect(page.getByLabel("金額")).toHaveValue("2500");
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/more/cards");
  await expect(page.getByRole("region", { name: "測試卡" })).toContainText("已繳清");
  await expect(page.getByRole("region", { name: "測試卡" })).toContainText("可用額度 $20,000");
  await expectBalance(page, "銀行", "$47,500");

  // 餘額調整：實際 47,600 → 留下一筆 +100 調整，不計收支
  await rowButton(page, "銀行").click();
  await page.getByRole("button", { name: "餘額調整（對帳）" }).click();
  const adj = page.getByRole("dialog", { name: "餘額調整" });
  await adj.getByLabel("實際餘額").fill("47600");
  await expect(adj).toContainText("+$100");
  await adj.getByRole("button", { name: "確認調整" }).click();
  await expect(page.getByText("已調整餘額")).toBeVisible();
  await expectBalance(page, "銀行", "$47,600");
  await page.goto("/transactions");
  await expect(page.getByText("支出 $2,500")).toBeVisible();
  await expect(page.getByText("收入 $0")).toBeVisible();
});

async function newAccount(page: Page, type: string, name: string, opening: string) {
  await page.goto("/more/accounts");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增帳戶" });
  await dialog.getByRole("button", { name: type, exact: true }).click();
  await dialog.getByLabel("帳戶名稱").fill(name);
  if (opening) await dialog.getByLabel(/^(初始餘額|初始欠款金額)$/).fill(opening);
  await dialog.getByRole("button", { name: "建立帳戶" }).click();
  await expect(page.getByText(`已建立「${name}」`)).toBeVisible();
}

test("重複交易：自動記帳與到期確認（可改金額）", async ({ page }) => {
  await newAccount(page, "銀行帳戶", "銀行", "50000");

  // 自動記帳：開始日＝今天 → 立即產生
  await page.goto("/more/recurring");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  let d = page.getByRole("dialog", { name: "新增重複交易" });
  await d.getByPlaceholder("例如：房租").fill("房租");
  await d.getByPlaceholder("0").fill("12000");
  await d.getByLabel("扣款帳戶").selectOption({ label: "銀行" });
  await d.getByLabel("分類").selectOption({ label: "住房" });
  await d.getByLabel("到期自動記帳").check();
  await d.getByRole("button", { name: "建立" }).click();
  await expect(page.getByText("已建立重複交易").last()).toBeVisible();
  await expect(page.getByRole("button", { name: /房租/ })).toContainText("每月");

  // 需確認：電費、水費。到期後打開 App 自動跳出確認
  for (const [name, amt, cat] of [["電費", "800", "日常生活"], ["水費", "300", "日常生活"]]) {
    await page.getByRole("button", { name: "新增", exact: true }).click();
    d = page.getByRole("dialog", { name: "新增重複交易" });
    await d.getByPlaceholder("例如：房租").fill(name);
    await d.getByPlaceholder("0").fill(amt);
    await d.getByLabel("扣款帳戶").selectOption({ label: "銀行" });
    await d.getByLabel("分類").selectOption({ label: cat });
    await d.getByRole("button", { name: "建立" }).click();
    await expect(page.getByText("已建立重複交易").last()).toBeVisible();
  }
  // 重複交易頁本身不跳出
  await expect(page.getByRole("dialog", { name: "今天要記帳嗎？" })).toHaveCount(0);

  await page.goto("/transactions");
  const prompt = page.getByRole("dialog", { name: "今天要記帳嗎？" });
  await expect(prompt).toBeVisible();
  const power = prompt.getByRole("listitem", { name: "電費 到期確認" });
  await power.getByLabel("電費 金額").fill("950");
  await power.getByRole("button", { name: "記帳" }).click();
  await expect(page.getByText("已記帳：電費")).toBeVisible();
  await expect(prompt.getByRole("listitem", { name: "電費 到期確認" })).toHaveCount(0);
  await expect(prompt.getByRole("listitem", { name: "水費 到期確認" })).toBeVisible();

  // 稍後：這次開啟期間不再跳出，首頁提醒仍列出
  await prompt.getByRole("button", { name: /稍後/ }).click();
  await expect(prompt).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("dialog", { name: "今天要記帳嗎？" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "提醒" })).toContainText("水費");

  // 下次打開 App（新分頁）會再提醒水費，電費已確認不再出現
  const again = await page.context().newPage();
  await again.goto("/");
  const p2 = again.getByRole("dialog", { name: "今天要記帳嗎？" });
  await expect(p2.getByRole("listitem", { name: "水費 到期確認" })).toBeVisible();
  await expect(p2.getByRole("listitem", { name: "電費 到期確認" })).toHaveCount(0);
  await p2.getByRole("listitem", { name: "水費 到期確認" }).getByRole("button", { name: "略過" }).click();
  await expect(again.getByText("已略過：水費")).toBeVisible();
  await expect(p2).toHaveCount(0);
  await again.close();

  // 房租 12000＋電費 950；重新整理不會重複記帳
  await page.reload();
  await expectBalance(page, "銀行", "$37,050");
});

test("分期付款：每期自動記帳，總額不預先計入", async ({ page }) => {
  await newAccount(page, "信用卡", "卡", "0");
  await page.goto("/more/installments");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const d = page.getByRole("dialog", { name: "新增分期" });
  await d.getByPlaceholder("例如：手機").fill("手機");
  await d.getByLabel("原始金額（本金）").fill("30000");
  await d.getByLabel("期數").fill("3");
  await d.getByLabel("手續費總額（選填）").fill("300");
  await d.getByLabel(/扣款帳戶/).selectOption({ label: "卡" });
  await d.getByLabel("分類").selectOption({ label: "購物" });
  await expect(d).toContainText("每期 $10,100");
  await d.getByRole("button", { name: "建立分期" }).click();
  await expect(page.getByText("已建立分期")).toBeVisible();
  await expect(page.getByRole("button", { name: /手機/ })).toContainText("已付 1/3 期");
  await expect(page.getByRole("button", { name: /手機/ })).toContainText("剩餘 $20,200");

  await page.goto("/transactions");
  await expect(page.getByText("支出 $10,100")).toBeVisible();

  await page.goto("/more/installments");
  await page.getByRole("button", { name: /手機/ }).click();
  await page.getByRole("button", { name: "提前清償" }).click();
  await page.getByRole("button", { name: "確認提前清償" }).click();
  await expect(page.getByText("已提前清償")).toBeVisible();
  await expect(page.getByRole("button", { name: /手機/ })).toContainText("已完成");
  // 第 1 期 10,100（含手續費 100）＋提前清償剩餘本金 20,000（未到期手續費免收）
  await expectBalance(page, "卡", "$30,100");
});

test("照片附件：記帳時加照片，明細可看到", async ({ page }) => {
  await newAccount(page, "現金", "錢包", "1000");
  await page.goto("/add");
  await page.getByLabel("金額").fill("88");
  await page.getByRole("radio", { name: "餐飲" }).click();
  await page.getByRole("button", { name: /日期、標籤與備註/ }).click();
  // 1×1 PNG
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.getByLabel("選擇照片").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: png });
  await expect(page.getByRole("button", { name: "待加入的照片 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/transactions");
  await page.getByRole("button", { name: /餐飲/ }).first().click();
  await page.getByRole("dialog", { name: "交易明細" }).getByRole("button", { name: "照片 1", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "照片" }).getByRole("img", { name: "交易照片" })).toBeVisible();
});
