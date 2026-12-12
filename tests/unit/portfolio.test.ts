import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, createTransaction, deleteTransactions, ensureSeeded } from "@/lib/db/repository";
import { convertExpenseToBuy, createAsset, deleteAsset, deleteTrade, saveTrade, setManualPrice } from "@/lib/db/investments";
import { confirmInvestmentOccurrence, confirmOccurrence, createRecurringRule, pendingOccurrences } from "@/lib/db/scheduled";
import { buildExpenseEntries, buildInvestmentCashEntries, computeAccountBalances, summarizePeriod, validateEntries } from "@/lib/finance/ledger";
import { quantityOn, summarizePortfolio } from "@/lib/finance/investments";
import { DEFAULT_BROKER, lotLabel, twCommission, twSellTax } from "@/lib/finance/tw-fees";
import { dec } from "@/lib/money/decimal";

describe("台股費用", () => {
  const broker = { discount: "0.28", minFee: "20", oddLotMinFee: "1" };
  it("手續費＝0.1425%×折扣，捨去到元，套用最低手續費", () => {
    // 100,000 × 0.001425 = 142.5 → 無折扣 142
    expect(twCommission(dec(100000), dec(1000), DEFAULT_BROKER).toFixed()).toBe("142");
    // 2.8 折：142.5 × 0.28 = 39.9 → 39
    expect(twCommission(dec(100000), dec(1000), broker).toFixed()).toBe("39");
    // 整股太小 → 最低 20；零股 → 最低 1
    expect(twCommission(dec(5000), dec(1000), broker).toFixed()).toBe("20");
    expect(twCommission(dec(4993), dec(25), broker).toFixed()).toBe("1");
    expect(twCommission(dec(0), dec(0), broker).toFixed()).toBe("0");
  });
  it("證交稅：股票 0.3%、ETF 0.1%，捨去到元", () => {
    expect(twSellTax(dec(123456), "stock").toFixed()).toBe("370");
    expect(twSellTax(dec(123456), "etf").toFixed()).toBe("123");
  });
  it("張數顯示", () => {
    expect(lotLabel(dec(2500))).toBe("2 張 500 股");
    expect(lotLabel(dec(3000))).toBe("3 張");
    expect(lotLabel(dec(25))).toBe("25 股（零股）");
  });
});

describe("投資現金分錄驗證", () => {
  it("買賣本金只有帳戶分錄、方向正確", () => {
    const buy = buildInvestmentCashEntries({ accountId: "a", amount: "1000", currency: "TWD", direction: "out" });
    expect(() => validateEntries("investment_buy", buy)).not.toThrow();
    expect(() => validateEntries("investment_sell", buy)).toThrow("賣出應增加現金");
    const withPnl = [...buy, { role: "expense" as const, accountId: null, categoryId: "c", amount: "1", currency: "TWD", baseAmount: "1" }];
    expect(() => validateEntries("investment_buy", withPnl)).toThrow("不可計入收支");
  });
});

let db: FinanceDB;
let n = 0;
beforeEach(async () => {
  db = new FinanceDB(`portfolio-${++n}`);
  await ensureSeeded(db);
});

const acctBase = {
  currency: "TWD", openingDate: "2026-01-01", icon: "", color: "", note: "", sortOrder: 0, includeInNetWorth: true,
  isActive: true, isArchived: false, hiddenOnDashboard: false,
};
const bank = () => createAccount(db, { ...acctBase, name: "銀行", type: "bank", openingBalance: "100000" });
const balance = async (id: string) => computeAccountBalances(await db.accounts.toArray(), await db.transactions.toArray()).get(id)!.toFixed();
const live = async () => (await db.transactions.toArray()).filter((t) => !t.deletedAt);
const portfolio = async () => summarizePortfolio(await db.investmentAssets.toArray(), await db.investmentTrades.toArray());

describe("投資交易", () => {
  it("買入、賣出：現金與持股同步，不計入收支，已實現損益正確", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "etf", symbol: "0050", name: "元大台灣50" });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", tradeTime: "10:00", quantity: "100", price: "100", fee: "20", cashAccountId: b.id });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-02", tradeTime: "10:00", quantity: "100", price: "120", fee: "20", cashAccountId: b.id });
    expect(await balance(b.id)).toBe("77960"); // 100000 − 10020 − 12020
    let p = await portfolio();
    expect(p.positions[0].holding!.quantity.toFixed()).toBe("200");
    expect(p.costBasis.toFixed()).toBe("22040");

    // 賣 50 股 @130，手續費 20、稅 6（ETF 0.1%）
    await saveTrade(db, { assetId: a.id, type: "sell", tradeDate: "2026-12-03", tradeTime: "10:00", quantity: "50", price: "130", fee: "20", tax: "6", cashAccountId: b.id });
    expect(await balance(b.id)).toBe("84434"); // +6500−26
    p = await portfolio();
    // 對應成本 22040/200×50 = 5510；淨收入 6474 → 已實現 964
    expect(p.realizedPnl.toFixed()).toBe("964");
    expect(p.costBasis.toFixed()).toBe("16530");

    const txs = await live();
    expect(txs.map((t) => t.kind).sort()).toEqual(["investment_buy", "investment_buy", "investment_sell"]);
    expect(txs.every((t) => t.investmentTradeId)).toBe(true);
    const s = summarizePeriod(txs, "2026-12-01", "2026-12-31");
    expect(s.income.toFixed()).toBe("0");
    expect(s.expense.toFixed()).toBe("0");
  });

  it("不可賣超；修改或刪除歷史交易會重新驗證", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "stock", symbol: "2330", name: "台積電" });
    const buy = await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "10", price: "1000", cashAccountId: b.id });
    await expect(
      saveTrade(db, { assetId: a.id, type: "sell", tradeDate: "2026-12-02", quantity: "11", price: "1000", cashAccountId: b.id }),
    ).rejects.toThrow("超過持有數量");
    // 賣出日期早於買入 → 賣超
    await expect(
      saveTrade(db, { assetId: a.id, type: "sell", tradeDate: "2026-11-30", quantity: "5", price: "1000", cashAccountId: b.id }),
    ).rejects.toThrow("2026-11-30 的賣出");
    await saveTrade(db, { assetId: a.id, type: "sell", tradeDate: "2026-12-02", quantity: "10", price: "1100", cashAccountId: b.id });
    // 把買入改成 5 股 → 後面的賣出會賣超，擋下且資料不變
    await expect(saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "5", price: "1000", cashAccountId: b.id }, buy.id)).rejects.toThrow("超過持有數量");
    await expect(deleteTrade(db, buy.id)).rejects.toThrow("超過持有數量");
    expect((await db.investmentTrades.get(buy.id))!.quantity).toBe("10");
    expect(await balance(b.id)).toBe("101000");
  });

  it("修改買入：現金流跟著更新；改成不影響帳戶則移除現金流", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "etf", symbol: "0056", name: "元大高股息" });
    const t = await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "1000", price: "38", fee: "54", cashAccountId: b.id });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "1000", price: "37", fee: "52", cashAccountId: b.id }, t.id);
    expect(await balance(b.id)).toBe("62948");
    expect((await live()).length).toBe(1);
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "1000", price: "37", fee: "52", cashAccountId: null }, t.id);
    expect(await balance(b.id)).toBe("100000");
    expect((await live()).length).toBe(0);
    expect((await portfolio()).costBasis.toFixed()).toBe("37052");
    // 一般交易頁不能直接刪除投資現金流
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "1000", price: "37", fee: "52", cashAccountId: b.id }, t.id);
    const tx = (await live())[0];
    await expect(deleteTransactions(db, [tx.id])).rejects.toThrow("投資頁面");
    // 從投資頁刪除：兩筆一起刪
    await deleteTrade(db, t.id);
    expect((await live()).length).toBe(0);
    expect(await balance(b.id)).toBe("100000");
  });

  it("股息：一筆經濟事件，記為收入一次，投資頁計入股息收入", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "etf", symbol: "0056", name: "元大高股息" });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-10-01", quantity: "2000", price: "38", cashAccountId: null });
    expect(quantityOn(await db.investmentTrades.toArray(), "2026-11-15").toFixed()).toBe("2000");
    await saveTrade(db, { assetId: a.id, type: "dividend", tradeDate: "2026-11-20", quantity: "2000", price: "0.866", grossAmount: "1732", fee: "10", cashAccountId: b.id });
    const txs = await live();
    expect(txs).toHaveLength(1);
    expect(txs[0].kind).toBe("dividend");
    expect(summarizePeriod(txs, "2026-11-01", "2026-11-30").income.toFixed()).toBe("1722");
    const p = await portfolio();
    expect(p.incomeReceived.toFixed()).toBe("1722");
    expect(p.costBasis.toFixed()).toBe("76000"); // 股息不影響成本
  });

  it("分割與配股：總成本不變", async () => {
    const a = await createAsset(db, { assetClass: "etf", symbol: "0050", name: "元大台灣50" });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-01-02", quantity: "100", price: "200", cashAccountId: null });
    await saveTrade(db, { assetId: a.id, type: "split", tradeDate: "2026-06-18", splitRatio: "4", cashAccountId: null });
    await saveTrade(db, { assetId: a.id, type: "stock_dividend", tradeDate: "2026-07-01", quantity: "10", cashAccountId: null });
    const h = (await portfolio()).positions[0].holding!;
    expect(h.quantity.toFixed()).toBe("410");
    expect(h.costBasis.toFixed()).toBe("20000");
  });

  it("市值：有價格用市價，沒有價格以成本計並列出；不可刪除仍有交易的資產", async () => {
    const a = await createAsset(db, { assetClass: "etf", symbol: "0050", name: "元大台灣50" });
    const c = await createAsset(db, { assetClass: "stock", symbol: "2330", name: "台積電" });
    await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-12-01", quantity: "100", price: "100", cashAccountId: null });
    await saveTrade(db, { assetId: c.id, type: "buy", tradeDate: "2026-12-01", quantity: "1", price: "1000", cashAccountId: null });
    await setManualPrice(db, a.id, "110", "2026-12-10");
    await expect(setManualPrice(db, c.id, "0")).rejects.toThrow("大於 0");
    const p = await portfolio();
    expect(p.marketValue.toFixed()).toBe("12000"); // 11000＋台積電以成本 1000
    expect(p.unrealizedPnl.toFixed()).toBe("1000");
    expect(p.unpriced.map((x) => x.symbol)).toEqual(["2330"]);
    expect(p.returnRate!.toFixed(4)).toBe("0.0909");
    await expect(deleteAsset(db, a.id)).rejects.toThrow("只能封存");
    await expect(createAsset(db, { assetClass: "etf", symbol: " 0050 ", name: "重複" })).rejects.toThrow("已經有 0050");
  });
});

describe("定期定額與轉換", () => {
  it("定期定額：必須確認，固定 ID 不重複；一般確認會被擋下", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "etf", symbol: "0050", name: "元大台灣50" });
    const ruleBase = {
      title: "0050 定期定額", kind: "investment_buy" as const, amount: "4993", accountId: b.id, toAccountId: null, categoryId: null,
      startDate: "2026-11-06", endDate: null, frequency: "monthly" as const, interval: 1, isPaused: false, note: "", tagIds: [], assetId: a.id,
    };
    await expect(createRecurringRule(db, { ...ruleBase, autoCreate: true })).rejects.toThrow("需要確認");
    await expect(createRecurringRule(db, { ...ruleBase, autoCreate: false, assetId: null })).rejects.toThrow("請選擇要買的股票");
    const rule = await createRecurringRule(db, { ...ruleBase, autoCreate: false });
    const pending = pendingOccurrences(await db.recurringRules.toArray(), "2026-12-12");
    expect(pending[0]).toMatchObject({ date: "2026-11-06", count: 2 });
    await expect(confirmOccurrence(db, rule.id, "2026-11-06", undefined, "2026-12-12")).rejects.toThrow("成交股數");
    const fill = { tradeDate: "2026-11-06", quantity: "24", price: "205.5", fee: "1", cashAccountId: b.id };
    await confirmInvestmentOccurrence(db, rule.id, "2026-11-06", fill, "2026-12-12");
    await expect(confirmInvestmentOccurrence(db, rule.id, "2026-11-06", fill, "2026-12-12")).rejects.toThrow("依日期順序");
    const txs = await live();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ kind: "investment_buy", recurringRuleId: rule.id, externalId: `recurring:${rule.id}:2026-11-06`, source: "recurring" });
    expect(await balance(b.id)).toBe("95067"); // 100000 − 24×205.5 − 1
    expect(pendingOccurrences(await db.recurringRules.toArray(), "2026-12-12")[0].date).toBe("2026-12-06");
  });

  it("把原本記成支出的定期定額轉成買入：支出刪除、改記買入，收支不再計入", async () => {
    const b = await bank();
    const a = await createAsset(db, { assetClass: "etf", symbol: "0050", name: "元大台灣50" });
    const cat = (await db.categories.filter((c) => c.kind === "expense").first())!;
    const exp = await createTransaction(db, {
      kind: "expense", title: "0050", occurredAt: "2026-12-12T09:00:00+08:00", occurredDate: "2026-12-12",
      entries: buildExpenseEntries({ accountId: b.id, categoryId: cat.id, amount: "4993", currency: "TWD" }),
    });
    await convertExpenseToBuy(db, exp.id, { assetId: a.id, type: "buy", tradeDate: "2026-12-12", quantity: "24", price: "208", fee: "1", cashAccountId: b.id });
    const txs = await live();
    expect(txs).toHaveLength(1);
    expect(txs[0].kind).toBe("investment_buy");
    expect(summarizePeriod(txs, "2026-12-01", "2026-12-31").expense.toFixed()).toBe("0");
    expect(await balance(b.id)).toBe("95007");
    expect((await db.transactions.get(exp.id))!.deletedAt).not.toBeNull();
    // 已轉換的交易不能再轉一次
    await expect(convertExpenseToBuy(db, exp.id, { assetId: a.id, type: "buy", tradeDate: "2026-12-12", quantity: "1", price: "1", cashAccountId: b.id })).rejects.toThrow("只能轉換");
  });
});
