import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FinanceDB } from "@/lib/db/local-db";
import { createAccount, ensureSeeded } from "@/lib/db/repository";
import { createAsset, saveTrade, setManualPrice } from "@/lib/db/investments";
import { cleanPrice, parseTpexMonth, parseTwseMonth, rocToIso } from "@/lib/market/parse";
import {
  ensureHistory,
  expectedLatestTradingDate,
  lookupSymbol,
  monthsBetween,
  needsRefresh,
  refreshLatestQuotes,
} from "@/lib/market/quotes";
import { downsample, eachDay, netWorthSeries, portfolioSeries, rangeStart } from "@/lib/finance/history";
import { latestPrice } from "@/lib/finance/investments";

// 證交所／櫃買中心回應格式（2026-12 實測）
const twse = (rows: string[][]) => ({
  stat: "OK",
  date: "20261201",
  title: "115年12月 0050 元大台灣50       各日成交資訊",
  fields: ["日期", "成交股數", "成交金額", "開盤價", "最高價", "最低價", "收盤價", "漲跌價差", "成交筆數", "註記"],
  data: rows.map(([d, c]) => [d, "1,000", "1,000", c, c, c, c, "+0.00", "10", ""]),
});
const tpex = {
  tables: [{ title: "個股日成交資訊", subtitle: "6488 環球晶 115年12月", data: [["115/12/01", "8,977", "5,456,109", "618.00", "618.00", "584.00", "1,618.00", "56.00", "12,314"]] }],
};

describe("官方資料解析", () => {
  it("民國日期與價格", () => {
    expect(rocToIso("115/12/01")).toBe("2026-12-01");
    expect(rocToIso("99/1/5")).toBe("2010-01-05");
    expect(rocToIso("abc")).toBeNull();
    expect(cleanPrice("1,234.50")).toBe("1234.50");
    expect(cleanPrice("--")).toBeNull();
    expect(cleanPrice("0.00")).toBeNull();
  });
  it("證交所月資料：取收盤價、略過無成交日、取名稱", () => {
    const r = parseTwseMonth(twse([["115/12/01", "97.90"], ["115/12/02", "--"], ["115/12/03", "99.20"]]), "0050", "2026-12")!;
    expect(r.name).toBe("元大台灣50");
    expect(r.market).toBe("TW");
    expect(r.bars).toEqual([
      { date: "2026-12-01", close: "97.90" },
      { date: "2026-12-03", close: "99.20" },
    ]);
    expect(parseTwseMonth({ stat: "很抱歉，沒有符合條件的資料!" }, "9999", "2026-12")).toBeNull();
  });
  it("櫃買中心月資料", () => {
    const r = parseTpexMonth(tpex, "6488", "2026-12")!;
    expect(r).toMatchObject({ name: "環球晶", market: "TWO", bars: [{ date: "2026-12-01", close: "1618.00" }] });
    expect(parseTpexMonth({ tables: [{ data: [] }] }, "6488", "2026-12")).toBeNull();
  });
});

describe("更新時機（台北時間）", () => {
  // 2026-12-14 是週一
  it("收盤 14:30 前用前一個交易日，週末回到週五", () => {
    expect(expectedLatestTradingDate(new Date("2026-12-14T06:00:00Z"))).toBe("2026-12-11"); // 週一 14:00 → 週五
    expect(expectedLatestTradingDate(new Date("2026-12-14T06:31:00Z"))).toBe("2026-12-14"); // 週一 14:31
    expect(expectedLatestTradingDate(new Date("2026-12-13T04:00:00Z"))).toBe("2026-12-11"); // 週日
  });
  it("已有最新收盤價就不連網；沒有時每小時最多重試一次", () => {
    const now = new Date("2026-12-14T07:00:00Z");
    expect(needsRefresh("2026-12-14", null, now)).toBe(false);
    expect(needsRefresh("2026-12-11", null, now)).toBe(true);
    expect(needsRefresh("2026-12-11", "2026-12-14T06:40:00Z", now)).toBe(false);
    expect(needsRefresh("2026-12-11", "2026-12-14T05:50:00Z", now)).toBe(true);
  });
  it("月份清單跨年", () => {
    expect(monthsBetween("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

// ------------------------------------------------------------------ 本機快取（假的行情來源）

let db: FinanceDB;
let n = 0;
const calls: string[] = [];
let failing = false;
const closes: Record<string, string[][]> = {
  "2026-11": [["115/11/27", "90.00"], ["115/11/30", "92.00"]],
  "2026-12": [["115/12/01", "97.90"], ["115/12/11", "86.15"]],
};

beforeEach(async () => {
  db = new FinanceDB(`market-${++n}`);
  await ensureSeeded(db);
  calls.length = 0;
  failing = false;
  vi.stubGlobal("fetch", async (input: string) => {
    calls.push(input);
    if (failing) throw new TypeError("network");
    const u = new URL(input, "http://localhost");
    const month = u.searchParams.get("month")!;
    if (u.searchParams.get("symbol") !== "0050" || !closes[month]) return new Response("{}", { status: 404 });
    const r = parseTwseMonth(twse(closes[month]), "0050", month);
    return Response.json(r);
  });
});
afterEach(() => vi.unstubAllGlobals());

const NOW = new Date("2026-12-12T08:00:00Z"); // 週六
async function setup() {
  const bank = await createAccount(db, {
    currency: "TWD", openingDate: "2026-11-01", icon: "", color: "", note: "", sortOrder: 0, includeInNetWorth: true,
    isActive: true, isArchived: false, hiddenOnDashboard: false, name: "銀行", type: "bank", openingBalance: "100000",
  });
  const a = await createAsset(db, { symbol: "0050", name: "元大台灣50", assetClass: "etf", exchange: "TWSE" });
  await saveTrade(db, { assetId: a.id, type: "buy", tradeDate: "2026-11-27", tradeTime: "10:00", quantity: "1000", price: "90", fee: "0", cashAccountId: bank.id });
  return { bank, a };
}

describe("收盤價快取", () => {
  it("代號查詢：名稱、上市、ETF、最後收盤", async () => {
    const r = await lookupSymbol("0050", NOW);
    expect(r).toMatchObject({ name: "元大台灣50", exchange: "TWSE", assetClass: "etf", lastClose: { date: "2026-12-11", close: "86.15" } });
    expect(await lookupSymbol("9999", NOW)).toBeNull();
  });

  it("更新持有股票的收盤價；已是最新就不再連網", async () => {
    const { a } = await setup();
    const r = await refreshLatestQuotes(db, { now: NOW });
    expect(r.updated).toEqual(["0050"]);
    const quotes = await db.priceQuotes.toArray();
    expect(latestPrice((await db.investmentAssets.get(a.id))!, quotes)).toMatchObject({ date: "2026-12-11", source: "TWSE" });
    calls.length = 0;
    const again = await refreshLatestQuotes(db, { now: NOW });
    expect(again.skipped).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("連線失敗時保留最後有效價格，不寫入 0", async () => {
    const { a } = await setup();
    await refreshLatestQuotes(db, { now: NOW });
    failing = true;
    const r = await refreshLatestQuotes(db, { now: NOW, force: true });
    expect(r.failed).toEqual(["0050"]);
    const p = latestPrice((await db.investmentAssets.get(a.id))!, await db.priceQuotes.toArray());
    expect(p?.price.toFixed()).toBe("86.15");
  });

  it("手動價格日期較新時優先", async () => {
    const { a } = await setup();
    await refreshLatestQuotes(db, { now: NOW });
    await setManualPrice(db, a.id, "88", "2026-12-12");
    const p = latestPrice((await db.investmentAssets.get(a.id))!, await db.priceQuotes.toArray());
    expect(p).toMatchObject({ date: "2026-12-12", source: "manual" });
  });

  it("歷史月份只下載一次", async () => {
    await setup();
    const r = await ensureHistory(db, { now: NOW });
    expect(r).toEqual({ fetched: 2, failed: 0 });
    calls.length = 0;
    await ensureHistory(db, { now: NOW });
    expect(calls).toHaveLength(0); // 11 月已完整；12 月已有資料（由每日更新負責）
    expect(await db.priceQuotes.count()).toBe(4);
  });
});

describe("走勢計算", () => {
  it("市值依當天或之前最近的收盤價；買入前為 0；沒有價格時以成本計", async () => {
    const { a } = await setup();
    const days = eachDay("2026-11-26", "2026-12-12");
    const before = portfolioSeries(await db.investmentAssets.toArray(), await db.investmentTrades.toArray(), [], days);
    expect(before[0].marketValue.toFixed()).toBe("0");
    expect(before[1].marketValue.toFixed()).toBe("90000"); // 11/27 無價格 → 成本

    await ensureHistory(db, { now: NOW });
    const quotes = await db.priceQuotes.toArray();
    const s = portfolioSeries([(await db.investmentAssets.get(a.id))!], await db.investmentTrades.toArray(), quotes, days);
    const at = (d: string) => s.find((p) => p.date === d)!;
    expect(at("2026-11-27").marketValue.toFixed()).toBe("90000");
    expect(at("2026-11-29").marketValue.toFixed()).toBe("90000"); // 週末沿用 11/27
    expect(at("2026-11-30").marketValue.toFixed()).toBe("92000");
    expect(at("2026-12-12").marketValue.toFixed()).toBe("86150");
    expect(at("2026-12-12").costBasis.toFixed()).toBe("90000");
  });

  it("淨資產＝帳戶餘額（自期初日起）＋投資市值", async () => {
    await setup();
    await ensureHistory(db, { now: NOW });
    const days = eachDay("2026-10-31", "2026-12-12");
    const invest = portfolioSeries(await db.investmentAssets.toArray(), await db.investmentTrades.toArray(), await db.priceQuotes.toArray(), days);
    const nw = netWorthSeries(await db.accounts.toArray(), await db.transactions.toArray(), invest);
    const at = (d: string) => nw.find((p) => p.date === d)!;
    expect(at("2026-10-31").netWorth.toFixed()).toBe("0"); // 期初日之前
    expect(at("2026-11-26").netWorth.toFixed()).toBe("100000");
    expect(at("2026-11-27").netWorth.toFixed()).toBe("100000"); // 買入：現金 −90000、市值 +90000
    expect(at("2026-12-12").cash.toFixed()).toBe("10000");
    expect(at("2026-12-12").netWorth.toFixed()).toBe("96150");
  });

  it("期間起點與取樣", () => {
    expect(rangeStart("1M", "2026-12-12", "2026-01-01")).toBe("2026-11-12");
    expect(rangeStart("1Y", "2026-12-12", "2026-06-01")).toBe("2026-06-01");
    expect(rangeStart("ALL", "2026-12-12", "2020-01-01")).toBe("2020-01-01");
    const d = downsample(eachDay("2026-01-01", "2026-12-31"), 10);
    expect(d).toHaveLength(10);
    expect(d[0]).toBe("2026-01-01");
    expect(d[9]).toBe("2026-12-31");
  });
});
