import { describe, expect, it } from "vitest";
import type { Account, Category, InvestmentAsset, InvestmentTrade, Tag, Transaction, TradeType } from "@/lib/domain/types";
import { buildExpenseEntries, buildIncomeEntries, buildRefundEntries, buildTransferEntries } from "@/lib/finance/ledger";
import { summarizePortfolio } from "@/lib/finance/investments";
import {
  accountShares,
  assetAllocation,
  bucketsBetween,
  cashflowSeries,
  categoryShares,
  change,
  investmentAllocation,
  investmentByYear,
  monthlyReport,
  tagShares,
  yearlyReport,
} from "@/lib/finance/analysis";
import { dec } from "@/lib/money/decimal";

const base = { createdAt: "", updatedAt: "", revision: 1, syncedRevision: null, deletedAt: null };
let n = 0;
function tx(kind: Transaction["kind"], date: string, entries: Transaction["entries"], p: Partial<Transaction> = {}): Transaction {
  return {
    ...base, id: `t${++n}`, kind, title: "", occurredAt: `${date}T12:00:00+08:00`, occurredDate: date, entries, fxRate: null,
    note: "", tagIds: [], investmentTradeId: null, recurringRuleId: null, installmentPlanId: null, refundOfId: null,
    externalId: null, source: "app", ...p,
  };
}
const cat = (id: string, name: string, kind: "income" | "expense", parentId: string | null = null): Category => ({
  ...base, id, name, kind, parentId, icon: "", color: "#000", sortOrder: 0, isHidden: false, isArchived: false, systemKey: null,
});
const acc = (id: string, name: string, type: Account["type"], p: Partial<Account> = {}): Account => ({
  ...base, id, name, type, currency: "TWD", openingBalance: "0", openingDate: "2026-01-01", icon: "", color: "#000", note: "",
  sortOrder: 0, includeInNetWorth: true, isActive: true, isArchived: false, hiddenOnDashboard: false, ...p,
} as Account);

const cats = new Map(
  [cat("food", "餐飲", "expense"), cat("lunch", "午餐", "expense", "food"), cat("dinner", "晚餐", "expense", "food"),
    cat("trans", "交通", "expense"), cat("salary", "薪資", "income")].map((c) => [c.id, c]),
);
const ex = (date: string, amount: string, categoryId: string, accountId = "cash", p: Partial<Transaction> = {}) =>
  tx("expense", date, buildExpenseEntries({ accountId, categoryId, amount, currency: "TWD" }), p);
const inc = (date: string, amount: string) => tx("income", date, buildIncomeEntries({ accountId: "bank", categoryId: "salary", amount, currency: "TWD" }));

const lunch = ex("2026-12-01", "120", "lunch", "cash", { tagIds: ["trip"] });
const txs = [
  lunch,
  ex("2026-12-01", "200", "dinner", "card", { tagIds: ["trip", "family"] }),
  ex("2026-12-03", "80", "food"),
  ex("2026-12-05", "50", "trans"),
  tx("refund", "2026-12-06", buildRefundEntries({ accountId: "cash", categoryId: "lunch", amount: "20", currency: "TWD" })),
  inc("2026-12-05", "50000"),
  tx("transfer", "2026-12-07", buildTransferEntries({ fromAccountId: "bank", toAccountId: "cash", amountOut: "3000", currencyOut: "TWD" })),
  ex("2026-11-10", "1000", "trans"),
  inc("2026-11-05", "48000"),
  ex("2025-12-10", "300", "food"),
  ex("2026-12-08", "999", "food", "cash", { deletedAt: "2026-12-09T00:00:00Z" }),
];
const N = (d: { toString(): string }) => d.toString();

describe("收支趨勢", () => {
  it("每日、每月、每年分組；沒有交易的區間為 0；轉帳不計、退款沖銷支出、已刪除不計", () => {
    expect(bucketsBetween("2026-11-29", "2026-12-02", "day").map((b) => b.key)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(bucketsBetween("2025-11-15", "2026-02-01", "month").map((b) => [b.key, b.to])).toEqual([
      ["2025-11", "2025-11-30"], ["2025-12", "2025-12-31"], ["2026-01", "2026-01-31"], ["2026-02", "2026-02-28"],
    ]);
    const days = cashflowSeries(txs, "2026-12-01", "2026-12-07", "day");
    expect(days.map((d) => N(d.expense))).toEqual(["320", "0", "80", "0", "50", "-20", "0"]);
    const months = cashflowSeries(txs, "2026-11-01", "2026-12-31", "month");
    expect(months.map((m) => [m.key, N(m.income), N(m.expense), N(m.net)])).toEqual([
      ["2026-11", "48000", "1000", "47000"],
      ["2026-12", "50000", "430", "49570"],
    ]);
    expect(cashflowSeries(txs, "2025-01-01", "2026-12-31", "year").map((y) => N(y.expense))).toEqual(["300", "1430"]);
  });
});

describe("占比", () => {
  it("分類依上層彙總並有子分類明細，退款沖銷所屬子分類", () => {
    const s = categoryShares(txs, "2026-12-01", "2026-12-31", "expense", cats);
    expect(s.map((x) => [x.id, N(x.amount), x.count])).toEqual([["food", "380", 4], ["trans", "50", 1]]);
    expect(s[0].share).toBeCloseTo(380 / 430);
    expect(s[0].children!.map((c) => [c.name, N(c.amount)])).toEqual([["晚餐", "200"], ["午餐", "100"], ["餐飲（未分子類）", "80"]]);
    expect(s[1].children).toBeUndefined();
  });

  it("帳戶與標籤統計", () => {
    const a = accountShares(txs, "2026-12-01", "2026-12-31", "expense", [acc("cash", "錢包", "cash"), acc("card", "信用卡", "credit_card")]);
    expect(a.map((x) => [x.name, N(x.amount), x.count])).toEqual([["錢包", "230", 4], ["信用卡", "200", 1]]);
    const tags: Tag[] = [{ ...base, id: "trip", name: "旅行", color: "#f00", isArchived: false } as Tag, { ...base, id: "family", name: "家庭", color: "#0f0", isArchived: false } as Tag];
    const t = tagShares(txs, "2026-12-01", "2026-12-31", "expense", tags);
    expect(t.map((x) => [x.name, N(x.amount)])).toEqual([["旅行", "320"], ["家庭", "200"], ["未加標籤", "110"]]);
  });
});

describe("報表", () => {
  it("月報：與上月、去年同月比較、儲蓄率、每日平均、最大支出", () => {
    const r = monthlyReport(txs, "2026-12", cats, "2026-12-10");
    expect(N(r.summary.expense)).toBe("430");
    expect(N(r.vsLastMonth.expense.diff)).toBe("-570");
    expect(r.vsLastMonth.expense.rate).toBeCloseTo(-0.57);
    expect(N(r.vsLastYear.expense.previous)).toBe("300");
    expect(r.savingsRate).toBeCloseTo(49570 / 50000);
    expect(N(r.dailyAverage)).toBe("43");
    expect(r.largest.map((t) => N(t.entries[1].amount))).toEqual(["200", "120", "80", "50"]);
    expect(r.daily).toHaveLength(31);
    expect(r.count).toBe(6);
  });

  it("年報：12 個月、平均每月支出、支出最高月份", () => {
    const r = yearlyReport(txs, "2026", cats);
    expect(r.months).toHaveLength(12);
    expect(N(r.monthlyAverageExpense)).toBe("715");
    expect(r.highestExpenseMonth?.key).toBe("2026-11");
    expect(r.vsLastYear.expense.rate).toBeCloseTo((1430 - 300) / 300);
  });

  it("變化率：前期為 0 時為 null", () => {
    expect(change(dec(10), dec(0)).rate).toBeNull();
    expect(change(dec(-50), dec(-100)).rate).toBeCloseTo(0.5);
  });
});

let k = 0;
function trade(assetId: string, type: TradeType, date: string, p: Partial<InvestmentTrade> = {}): InvestmentTrade {
  k++;
  return {
    ...base, id: `tr${k}`, createdAt: `2026-01-01T00:00:${String(k).padStart(2, "0")}Z`, assetId, type, tradeDate: date, tradeTime: "09:00:00",
    quantity: "0", price: "0", fee: "0", tax: "0", grossAmount: "0", splitRatio: null, cashAccountId: null, transactionId: null, note: "", ...p,
  };
}
const asset = (id: string, assetClass: InvestmentAsset["assetClass"], manualPrice: string | null): InvestmentAsset => ({
  ...base, id, assetClass, symbol: id, name: id, market: "TW", exchange: "TWSE", currency: "TWD", priceScale: 2, quantityScale: 0,
  isArchived: false, manualPrice, manualPriceDate: manualPrice ? "2026-12-10" : null,
});

describe("資產與投資分析", () => {
  const assets = [asset("0050", "etf", "200"), asset("2330", "stock", null)];
  const trades = [
    trade("0050", "buy", "2025-03-01", { quantity: "100", price: "150", fee: "20" }),
    trade("0050", "sell", "2026-02-01", { quantity: "50", price: "180", fee: "10", tax: "9" }),
    trade("0050", "dividend", "2026-07-01", { grossAmount: "300", fee: "10" }),
    trade("2330", "buy", "2026-05-01", { quantity: "10", price: "1000" }),
  ];
  const portfolio = summarizePortfolio(assets, trades);

  it("每年已實現損益、股息、投入金額", () => {
    const y = investmentByYear(assets, trades);
    expect(y.map((r) => [r.year, N(r.invested), N(r.realized), N(r.dividends)])).toEqual([
      ["2025", "15020", "0", "0"],
      ["2026", "10000", "1471", "290"],
    ]);
  });

  it("資產配置：帳戶依類型、投資依類別；負債另列；外幣與不計入淨資產的帳戶排除", () => {
    const accounts = [
      acc("cash", "錢包", "cash"), acc("bank", "銀行", "bank"), acc("card", "信用卡", "credit_card"),
      acc("usd", "美元", "foreign_currency", { currency: "USD" }), acc("hidden", "借給朋友", "other_asset", { includeInNetWorth: false }),
    ];
    const balances = new Map([["cash", dec(1000)], ["bank", dec(20000)], ["card", dec(-3000)], ["usd", dec(100)], ["hidden", dec(500)]]);
    const a = assetAllocation(accounts, balances, portfolio.positions);
    expect(a.assets.map((g) => [g.key, N(g.amount)])).toEqual([["bank", "20000"], ["stock", "10000"], ["etf", "10000"], ["cash", "1000"]]);
    expect(a.liabilities.map((g) => [g.label, N(g.amount)])).toEqual([["信用卡", "3000"]]);
    expect(N(a.netWorth)).toBe("38000");
    expect(a.excluded.map((x) => x.id)).toEqual(["usd"]);
    expect(a.assets[1].items[0].href).toBe("/investments/asset?id=2330");
    const i = investmentAllocation(portfolio.positions);
    expect(i.byClass.map((x) => [x.name, x.share])).toEqual([["ETF", 0.5], ["股票", 0.5]]);
    expect(i.byCurrency.map((x) => x.name)).toEqual(["TWD"]);
  });
});
