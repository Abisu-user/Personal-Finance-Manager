/**
 * 歷史走勢（純函式）：投資市值、投入成本、淨資產的每日數列。
 *
 * - 持股數量與成本依交易重播（computeHolding 的 timeline）。
 * - 價格取「當天或之前最近一筆」收盤價；尚無任何價格的日子以成本計（與總覽一致）。
 * - 手動價格只代表輸入當天的價格，視同一筆當天收盤價。
 * - 帳戶餘額＝期初餘額＋該日（含）以前的分錄；只計入主要貨幣、計入淨資產的帳戶。
 */
import type { Account, InvestmentAsset, InvestmentTrade, PriceQuote, Transaction } from "@/lib/domain/types";
import { computeHolding, type Holding } from "@/lib/finance/investments";
import { isLiability } from "@/lib/finance/ledger";
import { Dec, ZERO, dec } from "@/lib/money/decimal";

export interface SeriesPoint {
  date: string;
  marketValue: Dec;
  costBasis: Dec;
}

export interface NetWorthPoint {
  date: string;
  cash: Dec; // 帳戶資產−負債
  invest: Dec;
  netWorth: Dec;
}

export type Range = "1M" | "3M" | "1Y" | "ALL";

export function rangeStart(range: Range, today: string, firstDate: string | null): string {
  if (range === "ALL") return firstDate ?? today;
  const d = new Date(`${today}T00:00:00Z`);
  if (range === "1M") d.setUTCMonth(d.getUTCMonth() - 1);
  else if (range === "3M") d.setUTCMonth(d.getUTCMonth() - 3);
  else d.setUTCFullYear(d.getUTCFullYear() - 1);
  const s = d.toISOString().slice(0, 10);
  return firstDate && firstDate > s ? firstDate : s;
}

/** from～to 的每一天 */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < 20000) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** 平均取樣到最多 max 點，保留第一與最後一點 */
export function downsample<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

interface AssetTrack {
  timeline: Holding["timeline"];
  prices: Array<{ date: string; price: Dec }>;
}

function buildTracks(assets: InvestmentAsset[], trades: InvestmentTrade[], quotes: PriceQuote[]): AssetTrack[] {
  const tracks: AssetTrack[] = [];
  for (const a of assets) {
    if (a.deletedAt) continue;
    const ts = trades.filter((t) => !t.deletedAt && t.assetId === a.id);
    if (ts.length === 0) continue;
    let timeline: Holding["timeline"];
    try {
      timeline = computeHolding(ts).timeline;
    } catch {
      continue; // 交易資料有誤的股票不畫（總覽會顯示錯誤）
    }
    const prices = quotes
      .filter((q) => q.assetId === a.id && dec(q.price).gt(0))
      .map((q) => ({ date: q.date, price: dec(q.price) }));
    if (a.manualPrice && a.manualPriceDate && dec(a.manualPrice).gt(0) && !prices.some((p) => p.date === a.manualPriceDate))
      prices.push({ date: a.manualPriceDate, price: dec(a.manualPrice) });
    prices.sort((x, y) => x.date.localeCompare(y.date));
    tracks.push({ timeline, prices });
  }
  return tracks;
}

/** 依遞增日期查詢「當天或之前最後一筆」，以游標避免重複搜尋 */
function cursorLookup<T extends { date: string }>(list: T[]) {
  let i = -1;
  return (date: string): T | null => {
    while (i + 1 < list.length && list[i + 1].date <= date) i++;
    return i >= 0 ? list[i] : null;
  };
}

/** 投資市值與持有成本的每日數列（dates 必須遞增） */
export function portfolioSeries(
  assets: InvestmentAsset[],
  trades: InvestmentTrade[],
  quotes: PriceQuote[],
  dates: string[],
): SeriesPoint[] {
  const tracks = buildTracks(assets, trades, quotes).map((t) => ({
    state: cursorLookup(t.timeline),
    price: cursorLookup(t.prices),
  }));
  return dates.map((date) => {
    let mv = ZERO, cost = ZERO;
    for (const t of tracks) {
      const s = t.state(date);
      if (!s || s.quantity.lte(0)) continue;
      cost = cost.plus(s.costBasis);
      const p = t.price(date);
      mv = mv.plus(p ? s.quantity.times(p.price) : s.costBasis);
    }
    return { date, marketValue: mv, costBasis: cost };
  });
}

/** 第一筆交易日（無交易回傳 null） */
export function firstTradeDate(trades: InvestmentTrade[]): string | null {
  let first: string | null = null;
  for (const t of trades) if (!t.deletedAt && (!first || t.tradeDate < first)) first = t.tradeDate;
  return first;
}

/** 最早的帳戶期初日或交易日 */
export function firstActivityDate(accounts: Account[], txs: Transaction[], trades: InvestmentTrade[]): string | null {
  let first = firstTradeDate(trades);
  for (const a of accounts) if (!a.deletedAt && a.openingDate && (!first || a.openingDate < first)) first = a.openingDate;
  for (const t of txs) if (!t.deletedAt && (!first || t.occurredDate < first)) first = t.occurredDate;
  return first;
}

/**
 * 淨資產每日數列＝帳戶（主要貨幣、計入淨資產）餘額＋投資市值。
 * 帳戶期初餘額自 openingDate 起計入。外幣帳戶需匯率，目前不計入（與首頁一致）。
 */
export function netWorthSeries(
  accounts: Account[],
  txs: Transaction[],
  invest: SeriesPoint[],
  baseCurrency = "TWD",
): NetWorthPoint[] {
  const included = new Map<string, Account>();
  for (const a of accounts) if (!a.deletedAt && a.includeInNetWorth && a.currency === baseCurrency) included.set(a.id, a);

  // 每日變動量（資產口徑：負債帳戶分錄本來就是負數＝欠款增加）
  const deltas: Array<{ date: string; v: Dec }> = [];
  for (const a of included.values()) {
    const o = dec(a.openingBalance);
    deltas.push({ date: a.openingDate || "0000-00-00", v: isLiability(a) ? o.neg() : o });
  }
  for (const t of txs) {
    if (t.deletedAt) continue;
    for (const e of t.entries) {
      if (e.role !== "account" || !e.accountId || !included.has(e.accountId)) continue;
      deltas.push({ date: t.occurredDate, v: dec(e.amount) });
    }
  }
  deltas.sort((a, b) => a.date.localeCompare(b.date));

  let i = 0;
  let cash = ZERO;
  return invest.map((p) => {
    while (i < deltas.length && deltas[i].date <= p.date) cash = cash.plus(deltas[i++].v);
    return { date: p.date, cash, invest: p.marketValue, netWorth: cash.plus(p.marketValue) };
  });
}
