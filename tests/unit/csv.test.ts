import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, createTag, createTransaction, ensureSeeded } from "@/lib/db/repository";
import { buildExpenseEntries } from "@/lib/finance/ledger";
import {
  buildImportRows,
  commitImport,
  decodeCsv,
  guessMapping,
  parseAmountCell,
  parseCsv,
  parseDateCell,
  summarizeRows,
  toCsv,
  transactionsCsv,
} from "@/lib/data/csv";

let n = 0;
async function device() {
  const db = new FinanceDB(`csv-${++n}`);
  await ensureSeeded(db);
  return db;
}
const baseAcc = {
  type: "bank" as const, currency: "TWD", openingBalance: "0", openingDate: "2026-01-01", icon: "landmark",
  color: "#000", note: "", sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false,
};
const ctxOf = async (db: FinanceDB, accountId: string) => ({
  accounts: await db.accounts.toArray(),
  categories: await db.categories.toArray(),
  accountId,
  existing: await db.transactions.toArray(),
});

describe("CSV 文字", () => {
  it("解析引號、逗號、換行、分號分隔，並自動辨識 Big5", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nok"\n\n')).toEqual([["a", "b"], ["x, y", 'say "hi"\nok']]);
    expect(parseCsv("日期;金額\n2026-01-01;100")).toEqual([["日期", "金額"], ["2026-01-01", "100"]]);
    const utf8 = new TextEncoder().encode("\uFEFF日期,金額");
    expect(decodeCsv(utf8.buffer)).toEqual({ text: "日期,金額", encoding: "UTF-8" });
    const big5 = new Uint8Array([0xa4, 0xe9, 0xb4, 0xc1]); // 「日期」的 Big5
    expect(decodeCsv(big5.buffer)).toEqual({ text: "日期", encoding: "Big5" });
  });

  it("輸出 UTF-8 BOM、跳脫特殊字元、防止公式注入（負數不受影響）", () => {
    const s = toCsv([["名稱", "金額"], ['=HYPERLINK("x")', "-120"], ["a,b", "3"]]);
    expect(s.startsWith("\uFEFF")).toBe(true);
    expect(s).toContain(`"'=HYPERLINK(""x"")",-120`);
    expect(s).toContain('"a,b",3');
  });

  it("日期與金額格式", () => {
    expect(parseDateCell("2026/1/5")).toEqual({ date: "2026-01-05", time: null });
    expect(parseDateCell("115/12/01")).toEqual({ date: "2026-12-01", time: null });
    expect(parseDateCell("1151201")).toEqual({ date: "2026-12-01", time: null });
    expect(parseDateCell("20261201")).toEqual({ date: "2026-12-01", time: null });
    expect(parseDateCell("2026年12月1日 9:05")).toEqual({ date: "2026-12-01", time: "09:05" });
    expect(parseDateCell("2026-02-30")).toBeNull();
    expect(parseDateCell("昨天")).toBeNull();
    expect(parseAmountCell("NT$1,200")).toBe("1200");
    expect(parseAmountCell("(350)")).toBe("-350");
    expect(parseAmountCell("350-")).toBe("-350");
    expect(parseAmountCell("-1,234.5")).toBe("-1234.5");
    expect(parseAmountCell("")).toBeNull();
    expect(parseAmountCell("1.234")).toBe("invalid");
    expect(parseAmountCell("abc")).toBe("invalid");
  });

  it("依標題猜欄位", () => {
    expect(guessMapping(["交易日期", "摘要", "支出金額", "存入金額", "餘額", "備註"])).toMatchObject({
      date: 0, title: 1, outAmount: 2, inAmount: 3, note: 5, direction: "two_columns", hasHeader: true,
    });
    expect(guessMapping(["日期", "時間", "類型", "名稱", "金額", "幣別", "帳戶", "轉入帳戶", "分類", "標籤", "備註"])).toMatchObject({
      date: 0, time: 1, type: 2, title: 3, amount: 4, account: 6, category: 8, note: 10, direction: "type_column",
    });
    expect(guessMapping(["2026/12/01", "午餐", "-120"])).toMatchObject({ hasHeader: false, date: 0, title: 1, amount: 2 });
  });
});

describe("CSV 匯入", () => {
  it("預覽每一列、說明錯誤、重複檢查，一次寫入；同一檔案再匯入全部視為重複", async () => {
    const db = await device();
    const bank = await createAccount(db, { ...baseAcc, name: "銀行" });
    const food = (await db.categories.filter((c) => c.name === "餐飲").first())!;
    // 已手動記過的一筆：同日同額同帳戶
    await createTransaction(db, {
      kind: "expense", title: "午餐", occurredAt: "2026-12-02T12:00:00+08:00", occurredDate: "2026-12-02",
      entries: buildExpenseEntries({ accountId: bank.id, categoryId: food.id, amount: "120", currency: "TWD" }),
    });
    const text = [
      "交易日期,摘要,支出金額,存入金額,分類",
      "2026/12/01,咖啡,65,,餐飲",
      "2026/12/01,咖啡,65,,餐飲", // 同一天兩杯：都要匯入
      "2026/12/02,午餐,120,,餐飲", // 與手動記錄相同 → 疑似重複
      "2026/12/03,薪水,,50000,薪資",
      "2026/12/04,不知道,30,,沒這分類",
      "2026/13/01,錯日期,10,,",
      "2026/12/05,兩邊都有,10,20,",
    ].join("\n");
    const rows = parseCsv(text);
    const m = guessMapping(rows[0]);
    const built = buildImportRows(rows, m, await ctxOf(db, bank.id));
    expect(summarizeRows(built)).toEqual({ ok: 4, duplicate: 0, similar: 1, error: 2 });
    expect(built[5]).toMatchObject({ line: 7, status: "error", error: "日期無法辨識：「2026/13/01」" });
    expect(built[6].error).toBe("同一列同時有支出與收入金額");
    expect(built[3]).toMatchObject({ kind: "income", amount: "50000" });
    expect(built[4].warnings[0]).toContain("找不到分類「沒這分類」");
    const other = (await db.categories.filter((c) => c.systemKey === "expense_other").first())!;
    expect(built[4].categoryId).toBe(other.id);

    expect(await commitImport(db, built, false)).toBe(4);
    const imported = (await db.transactions.toArray()).filter((t) => t.source === "import");
    expect(imported).toHaveLength(4);
    expect(imported.find((t) => t.title === "薪水")!.occurredAt).toBe("2026-12-03T12:00:00+08:00");
    expect(await db.syncQueue.where("entity").equals("transactions").count()).toBe(5);

    const again = buildImportRows(rows, m, await ctxOf(db, bank.id));
    expect(summarizeRows(again)).toEqual({ ok: 0, duplicate: 4, similar: 1, error: 2 });
    expect(await commitImport(db, again, true)).toBe(1); // 只多了選擇匯入的疑似重複
  });

  it("各種收支判斷方式與外幣帳戶限制", async () => {
    const db = await device();
    const bank = await createAccount(db, { ...baseAcc, name: "銀行" });
    const usd = await createAccount(db, { ...baseAcc, name: "美元", currency: "USD" });
    const rows = parseCsv("日期,金額,類型\n2026-12-01,-100,支出\n2026-12-01,200,收入\n2026-12-01,50,轉帳");
    const ctx = await ctxOf(db, bank.id);
    const base = { ...guessMapping(rows[0]) };
    expect(buildImportRows(rows, { ...base, direction: "sign" }, ctx).map((r) => r.kind)).toEqual(["expense", "income", "income"]);
    expect(buildImportRows(rows, { ...base, direction: "sign_reversed" }, ctx).map((r) => r.kind)).toEqual(["income", "expense", "expense"]);
    const byType = buildImportRows(rows, { ...base, direction: "type_column" }, ctx);
    expect(byType.map((r) => r.kind ?? r.error)).toEqual(["expense", "income", expect.stringContaining("轉帳、投資請在 App 內輸入")]);
    expect(buildImportRows(rows, base, { ...ctx, accountId: usd.id })[0].error).toContain("外幣帳戶");
  });
});

describe("CSV 匯出", () => {
  it("匯出交易並可依日期篩選；自己的匯出檔可直接匯回", async () => {
    const db = await device();
    const bank = await createAccount(db, { ...baseAcc, name: "銀行" });
    const tag = await createTag(db, { name: "旅行", color: "#f00" });
    const food = (await db.categories.filter((c) => c.name === "餐飲").first())!;
    for (const [d, amt] of [["2026-11-30", "80"], ["2026-12-01", "120"]]) {
      await createTransaction(db, {
        kind: "expense", title: "午餐", occurredAt: `${d}T12:30:00+08:00`, occurredDate: d, tagIds: [tag.id], note: "公司附近",
        entries: buildExpenseEntries({ accountId: bank.id, categoryId: food.id, amount: amt, currency: "TWD" }),
      });
    }
    const ctx = { accounts: await db.accounts.toArray(), categories: await db.categories.toArray(), tags: await db.tags.toArray() };
    const all = await db.transactions.toArray();
    const dec = transactionsCsv(all, ctx, { from: "2026-12-01", to: "2026-12-31" });
    expect(dec.count).toBe(1);
    const rows = parseCsv(dec.csv.replace(/^\uFEFF/, ""));
    expect(rows[1]).toEqual(["2026-12-01", "12:30", "支出", "午餐", "120", "TWD", "銀行", "", "餐飲", "旅行", "公司附近"]);

    // 匯回另一台裝置：欄位自動對應
    const other = await device();
    const b2 = await createAccount(other, { ...baseAcc, name: "銀行" });
    const full = parseCsv(transactionsCsv(all, ctx).csv.replace(/^\uFEFF/, ""));
    const built = buildImportRows(full, guessMapping(full[0]), await ctxOf(other, "nope"));
    expect(built.map((r) => [r.status, r.accountId, r.time])).toEqual([["ok", b2.id, "12:30"], ["ok", b2.id, "12:30"]]);
  });
});
