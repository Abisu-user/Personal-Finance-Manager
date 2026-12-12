/**
 * 財務分析（Phase 8）：純函式，不依賴 UI。
 * 收支一律以分錄的 baseAmount（主要貨幣）計算，規則與 summarizePeriod 相同：
 * 轉帳、繳卡費、投資本金、換匯不計收支；退款是負的支出。
 */
import type {
  Account,
  AccountType,
  AssetClass,
  Category,
  InvestmentAsset,
  InvestmentTrade,
  Tag,
  Transaction,
} from "@/lib/domain/types";
import { computeHolding, incomeNet, type PositionSummary } from "@/lib/finance/investments";
import { isLiability, summarizePeriod, type PeriodSummary } from "@/lib/finance/ledger";
import { ZERO, dec, type Dec } from "@/lib/money/decimal";
import { monthRange, shiftMonth } from "@/lib/utils/time";

// ------------------------------------------------------------------ 期間

export type Granularity = "day" | "month" | "year";

export interface FlowBucket {
  key: string;
  from: string;
  to: string;
  income: Dec;
  expense: Dec;
  net: Dec;
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function bucketKey(date: string, g: Granularity): string {
  return g === "day" ? date : g === "month" ? date.slice(0, 7) : date.slice(0, 4);
}

/** 期間內所有區間（沒有交易的區間也會出現，金額為 0） */
export function bucketsBetween(from: string, to: string, g: Granularity): FlowBucket[] {
  const out: FlowBucket[] = [];
  const empty = (key: string, f: string, t: string) => ({ key, from: f, to: t, income: ZERO, expense: ZERO, net: ZERO });
  if (g === "day") {
    for (let d = from; d <= to && out.length < 3700; d = addDays(d, 1)) out.push(empty(d, d, d));
  } else if (g === "month") {
    for (let m = from.slice(0, 7); m <= to.slice(0, 7) && out.length < 1200; m = shiftMonth(`${m}-01`, 1).slice(0, 7)) {
      const [y, mo] = m.split("-").map(Number);
      out.push(empty(m, `${m}-01`, `${m}-${pad(lastDay(y, mo))}`));
    }
  } else {
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) out.push(empty(String(y), `${y}-01-01`, `${y}-12-31`));
  }
  return out;
}

/** 收支趨勢：每日／每月／每年的收入、支出、結餘 */
export function cashflowSeries(txs: Transaction[], from: string, to: string, g: Granularity): FlowBucket[] {
  const buckets = bucketsBetween(from, to, g);
  const idx = new Map(buckets.map((b, i) => [b.key, i]));
  for (const t of txs) {
    if (t.deletedAt || t.occurredDate < from || t.occurredDate > to) continue;
    const i = idx.get(bucketKey(t.occurredDate, g));
    if (i === undefined) continue;
    const b = buckets[i];
    for (const e of t.entries) {
      if (e.role === "income") b.income = b.income.plus(dec(e.baseAmount));
      else if (e.role === "expense") b.expense = b.expense.plus(dec(e.baseAmount));
    }
  }
  for (const b of buckets) b.net = b.income.minus(b.expense);
  return buckets;
}

// ------------------------------------------------------------------ 占比

export interface ShareItem {
  id: string;
  name: string;
  amount: Dec;
  /** 0–1；只在總額為正時計算 */
  share: number;
  count: number;
  color?: string;
  children?: ShareItem[];
}

const shareOf = (amount: Dec, total: Dec) => (total.gt(0) && amount.gt(0) ? amount.div(total).toNumber() : 0);

function finalize(items: ShareItem[]): ShareItem[] {
  const total = items.reduce((s, x) => (x.amount.gt(0) ? s.plus(x.amount) : s), ZERO);
  return items
    .filter((x) => !x.amount.isZero())
    .map((x) => ({ ...x, share: shareOf(x.amount, total), children: x.children ? finalize(x.children) : undefined }))
    .sort((a, b) => b.amount.cmp(a.amount));
}

const inRange = (t: Transaction, from: string, to: string) => !t.deletedAt && t.occurredDate >= from && t.occurredDate <= to;

/** 分類占比（依上層分類彙總，children 為子分類明細；直接記在上層的列為「上層名稱（未分子類）」） */
export function categoryShares(
  txs: Transaction[],
  from: string,
  to: string,
  kind: "income" | "expense",
  categories: Map<string, Category>,
): ShareItem[] {
  const top = new Map<string, ShareItem & { children: ShareItem[]; txIds: Set<string> }>();
  for (const t of txs) {
    if (!inRange(t, from, to)) continue;
    for (const e of t.entries) {
      if (e.role !== kind || !e.categoryId) continue;
      const c = categories.get(e.categoryId);
      const parent = c?.parentId ? categories.get(c.parentId) : c;
      const pid = parent?.id ?? e.categoryId;
      let g = top.get(pid);
      if (!g) {
        g = { id: pid, name: parent?.name ?? "已刪除分類", amount: ZERO, share: 0, count: 0, color: parent?.color, children: [], txIds: new Set() };
        top.set(pid, g);
      }
      const amt = dec(e.baseAmount);
      g.amount = g.amount.plus(amt);
      g.txIds.add(t.id);
      const childId = c?.parentId ? c.id : `${pid}:self`;
      let ch = g.children.find((x) => x.id === childId);
      if (!ch) {
        ch = { id: childId, name: c?.parentId ? c.name : `${g.name}（未分子類）`, amount: ZERO, share: 0, count: 0, color: c?.color };
        g.children.push(ch);
      }
      ch.amount = ch.amount.plus(amt);
      ch.count++;
    }
  }
  return finalize(
    [...top.values()].map(({ txIds, children, ...g }) => ({
      ...g,
      count: txIds.size,
      // 只有「未分子類」一項時不需要明細
      children: children.length === 1 && children[0].id.endsWith(":self") ? undefined : children,
    })),
  );
}

/** 一筆交易的收入或支出金額（主要貨幣） */
function flowOf(t: Transaction, kind: "income" | "expense"): Dec {
  return t.entries.filter((e) => e.role === kind).reduce((s, e) => s.plus(dec(e.baseAmount)), ZERO);
}

/** 帳戶收支統計：依付款（或入帳）帳戶彙總 */
export function accountShares(txs: Transaction[], from: string, to: string, kind: "income" | "expense", accounts: Account[]): ShareItem[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const m = new Map<string, ShareItem>();
  for (const t of txs) {
    if (!inRange(t, from, to)) continue;
    const amt = flowOf(t, kind);
    if (amt.isZero()) continue;
    const accId = t.entries.find((e) => e.role === "account" && e.accountId)?.accountId ?? "none";
    const a = byId.get(accId);
    const item = m.get(accId) ?? { id: accId, name: a?.name ?? "已刪除帳戶", amount: ZERO, share: 0, count: 0, color: a?.color };
    item.amount = item.amount.plus(amt);
    item.count++;
    m.set(accId, item);
  }
  return finalize([...m.values()]);
}

/** 標籤收支統計：有多個標籤的交易在每個標籤都計入；沒有標籤的列為「未加標籤」 */
export function tagShares(txs: Transaction[], from: string, to: string, kind: "income" | "expense", tags: Tag[]): ShareItem[] {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const m = new Map<string, ShareItem>();
  for (const t of txs) {
    if (!inRange(t, from, to)) continue;
    const amt = flowOf(t, kind);
    if (amt.isZero()) continue;
    const ids = t.tagIds.length ? t.tagIds : ["none"];
    for (const id of ids) {
      const tag = byId.get(id);
      const item = m.get(id) ?? { id, name: id === "none" ? "未加標籤" : (tag?.name ?? "已刪除標籤"), amount: ZERO, share: 0, count: 0, color: tag?.color };
      item.amount = item.amount.plus(amt);
      item.count++;
      m.set(id, item);
    }
  }
  return finalize([...m.values()]);
}

// ------------------------------------------------------------------ 比較

export interface Change {
  current: Dec;
  previous: Dec;
  diff: Dec;
  /** 變化率；前期為 0 時為 null */
  rate: number | null;
}

export function change(current: Dec, previous: Dec): Change {
  return {
    current,
    previous,
    diff: current.minus(previous),
    rate: previous.isZero() ? null : current.minus(previous).div(previous.abs()).toNumber(),
  };
}

/** 儲蓄率＝結餘 ÷ 收入；沒有收入時為 null */
export const savingsRate = (s: PeriodSummary) => (s.income.gt(0) ? s.net.div(s.income).toNumber() : null);

// ------------------------------------------------------------------ 月報、年報

export interface MonthlyReport {
  month: string; // YYYY-MM
  from: string;
  to: string;
  summary: PeriodSummary;
  vsLastMonth: { income: Change; expense: Change; net: Change };
  vsLastYear: { income: Change; expense: Change; net: Change };
  savingsRate: number | null;
  daily: FlowBucket[];
  expenseByCategory: ShareItem[];
  incomeByCategory: ShareItem[];
  largest: Transaction[];
  count: number;
  /** 當月平均每日支出（當月尚未結束時以到今天為止的天數計） */
  dailyAverage: Dec;
}

function compareSummaries(a: PeriodSummary, b: PeriodSummary) {
  return { income: change(a.income, b.income), expense: change(a.expense, b.expense), net: change(a.net, b.net) };
}

export function monthlyReport(txs: Transaction[], month: string, categories: Map<string, Category>, today: string): MonthlyReport {
  const { from, to } = monthRange(`${month}-01`);
  const prev = monthRange(shiftMonth(`${month}-01`, -1));
  const lastYear = monthRange(`${Number(month.slice(0, 4)) - 1}${month.slice(4)}-01`);
  const summary = summarizePeriod(txs, from, to);
  const inMonth = txs.filter((t) => inRange(t, from, to));
  const days = today >= to ? Number(to.slice(8)) : today >= from ? Number(today.slice(8)) : Number(to.slice(8));
  const flowTx = inMonth.filter((t) => !flowOf(t, "expense").isZero() || !flowOf(t, "income").isZero());
  return {
    month,
    from,
    to,
    summary,
    vsLastMonth: compareSummaries(summary, summarizePeriod(txs, prev.from, prev.to)),
    vsLastYear: compareSummaries(summary, summarizePeriod(txs, lastYear.from, lastYear.to)),
    savingsRate: savingsRate(summary),
    daily: cashflowSeries(txs, from, to, "day"),
    expenseByCategory: categoryShares(txs, from, to, "expense", categories),
    incomeByCategory: categoryShares(txs, from, to, "income", categories),
    largest: [...inMonth]
      .filter((t) => flowOf(t, "expense").gt(0))
      .sort((a, b) => flowOf(b, "expense").cmp(flowOf(a, "expense")))
      .slice(0, 5),
    count: flowTx.length,
    dailyAverage: days > 0 ? summary.expense.div(days) : ZERO,
  };
}

export interface YearlyReport {
  year: string;
  summary: PeriodSummary;
  vsLastYear: { income: Change; expense: Change; net: Change };
  savingsRate: number | null;
  months: FlowBucket[];
  expenseByCategory: ShareItem[];
  incomeByCategory: ShareItem[];
  /** 有收支的月份平均每月支出 */
  monthlyAverageExpense: Dec;
  highestExpenseMonth: FlowBucket | null;
}

export function yearlyReport(txs: Transaction[], year: string, categories: Map<string, Category>): YearlyReport {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const summary = summarizePeriod(txs, from, to);
  const last = summarizePeriod(txs, `${Number(year) - 1}-01-01`, `${Number(year) - 1}-12-31`);
  const months = cashflowSeries(txs, from, to, "month");
  const active = months.filter((m) => !m.income.isZero() || !m.expense.isZero());
  const highest = active.reduce<FlowBucket | null>((h, m) => (!h || m.expense.gt(h.expense) ? m : h), null);
  return {
    year,
    summary,
    vsLastYear: compareSummaries(summary, last),
    savingsRate: savingsRate(summary),
    months,
    expenseByCategory: categoryShares(txs, from, to, "expense", categories),
    incomeByCategory: categoryShares(txs, from, to, "income", categories),
    monthlyAverageExpense: active.length ? summary.expense.div(active.length) : ZERO,
    highestExpenseMonth: highest && highest.expense.gt(0) ? highest : null,
  };
}

// ------------------------------------------------------------------ 資產分析

export type AllocationKey =
  | "cash"
  | "bank"
  | "e_money"
  | "foreign"
  | "stock"
  | "etf"
  | "bond"
  | "fund"
  | "other_asset"
  | "credit_card"
  | "other_liability";

export const ALLOCATION_LABEL: Record<AllocationKey, string> = {
  cash: "現金",
  bank: "銀行與證券交割",
  e_money: "電子支付與儲值",
  foreign: "外幣",
  stock: "股票",
  etf: "ETF",
  bond: "債券",
  fund: "基金",
  other_asset: "其他資產",
  credit_card: "信用卡",
  other_liability: "其他負債",
};

const ACCOUNT_GROUP: Record<AccountType, AllocationKey> = {
  cash: "cash",
  bank: "bank",
  brokerage: "bank",
  e_wallet: "e_money",
  stored_value: "e_money",
  foreign_currency: "foreign",
  other_asset: "other_asset",
  credit_card: "credit_card",
  other_liability: "other_liability",
};

const CLASS_GROUP: Record<AssetClass, AllocationKey> = { stock: "stock", etf: "etf", bond: "bond", fund: "fund", currency: "foreign" };

export interface AllocationGroup {
  key: AllocationKey;
  label: string;
  /** 資產為正數；負債為欠款（正數） */
  amount: Dec;
  share: number;
  items: { id: string; name: string; amount: Dec; href: string }[];
}

export interface AssetAllocation {
  assets: AllocationGroup[];
  liabilities: AllocationGroup[];
  totalAssets: Dec;
  totalLiabilities: Dec;
  netWorth: Dec;
  /** 外幣帳戶（尚無匯率，不計入） */
  excluded: Account[];
}

/**
 * 資產配置：帳戶依類型、投資依資產類別分組。
 * 投資以市值計（沒有價格者以成本計，同首頁淨資產）。不計入淨資產的帳戶與外幣帳戶不列入。
 */
export function assetAllocation(accounts: Account[], balances: Map<string, Dec>, positions: PositionSummary[], baseCurrency = "TWD"): AssetAllocation {
  const groups = new Map<AllocationKey, AllocationGroup>();
  const add = (key: AllocationKey, item: AllocationGroup["items"][number]) => {
    const g = groups.get(key) ?? { key, label: ALLOCATION_LABEL[key], amount: ZERO, share: 0, items: [] };
    g.amount = g.amount.plus(item.amount);
    g.items.push(item);
    groups.set(key, g);
  };
  const excluded: Account[] = [];
  for (const a of accounts) {
    if (a.deletedAt || !a.includeInNetWorth) continue;
    if (a.currency !== baseCurrency) {
      excluded.push(a);
      continue;
    }
    const bal = balances.get(a.id) ?? ZERO;
    if (bal.isZero()) continue;
    const amount = isLiability(a) ? bal.neg() : bal;
    add(ACCOUNT_GROUP[a.type], { id: a.id, name: a.name, amount, href: `/transactions?account=${a.id}` });
  }
  for (const p of positions) {
    if (!p.holding || p.holding.quantity.lte(0) || p.asset.currency !== baseCurrency) continue;
    const amount = p.marketValue ?? p.holding.costBasis;
    add(CLASS_GROUP[p.asset.assetClass], { id: p.asset.id, name: `${p.asset.name}（${p.asset.symbol}）`, amount, href: `/investments/asset?id=${p.asset.id}` });
  }
  const isLiab = (k: AllocationKey) => k === "credit_card" || k === "other_liability";
  const all = [...groups.values()].map((g) => ({ ...g, items: g.items.sort((a, b) => b.amount.cmp(a.amount)) }));
  const assets = all.filter((g) => !isLiab(g.key));
  const liabilities = all.filter((g) => isLiab(g.key));
  const totalAssets = assets.reduce((s, g) => s.plus(g.amount), ZERO);
  const totalLiabilities = liabilities.reduce((s, g) => s.plus(g.amount), ZERO);
  const positive = assets.reduce((s, g) => (g.amount.gt(0) ? s.plus(g.amount) : s), ZERO);
  const order = (Object.keys(ALLOCATION_LABEL) as AllocationKey[]).reduce<Record<string, number>>((o, k, i) => ({ ...o, [k]: i }), {});
  return {
    assets: assets.map((g) => ({ ...g, share: shareOf(g.amount, positive) })).sort((a, b) => b.amount.cmp(a.amount) || order[a.key] - order[b.key]),
    liabilities: liabilities.map((g) => ({ ...g, share: shareOf(g.amount, totalLiabilities) })).sort((a, b) => b.amount.cmp(a.amount)),
    totalAssets,
    totalLiabilities,
    netWorth: totalAssets.minus(totalLiabilities),
    excluded,
  };
}

// ------------------------------------------------------------------ 投資分析

export interface InvestmentYear {
  year: string;
  realized: Dec;
  dividends: Dec;
  interest: Dec;
  /** 當年買入成本（含費用） */
  invested: Dec;
}

/** 每年已實現損益、股息、利息與投入金額 */
export function investmentByYear(assets: InvestmentAsset[], trades: InvestmentTrade[]): InvestmentYear[] {
  const years = new Map<string, InvestmentYear>();
  const get = (y: string) => {
    let r = years.get(y);
    if (!r) {
      r = { year: y, realized: ZERO, dividends: ZERO, interest: ZERO, invested: ZERO };
      years.set(y, r);
    }
    return r;
  };
  const live = trades.filter((t) => !t.deletedAt);
  for (const a of assets) {
    if (a.deletedAt) continue;
    const ts = live.filter((t) => t.assetId === a.id);
    if (!ts.length) continue;
    let h;
    try {
      h = computeHolding(ts);
    } catch {
      continue; // 資料有誤的資產另於投資頁顯示錯誤
    }
    let prevRealized = ZERO;
    let prevCost = ZERO;
    let prevQty = ZERO;
    for (const step of h.timeline) {
      const y = get(step.date.slice(0, 4));
      y.realized = y.realized.plus(step.realizedPnl.minus(prevRealized));
      // 買入：成本與股數同時增加
      if (step.quantity.gt(prevQty) && step.costBasis.gt(prevCost)) y.invested = y.invested.plus(step.costBasis.minus(prevCost));
      prevRealized = step.realizedPnl;
      prevCost = step.costBasis;
      prevQty = step.quantity;
    }
    for (const t of ts) {
      if (t.type === "dividend") get(t.tradeDate.slice(0, 4)).dividends = get(t.tradeDate.slice(0, 4)).dividends.plus(incomeNet(t));
      if (t.type === "interest") get(t.tradeDate.slice(0, 4)).interest = get(t.tradeDate.slice(0, 4)).interest.plus(incomeNet(t));
    }
  }
  return [...years.values()].sort((a, b) => a.year.localeCompare(b.year));
}

export const ASSET_CLASS_LABEL: Record<AssetClass, string> = { stock: "股票", etf: "ETF", bond: "債券", fund: "基金", currency: "外幣" };

/** 投資配置：依資產類別與幣別（市值，沒有價格以成本計） */
export function investmentAllocation(positions: PositionSummary[]) {
  const byClass = new Map<string, ShareItem>();
  const byCurrency = new Map<string, ShareItem>();
  for (const p of positions) {
    if (!p.holding || p.holding.quantity.lte(0)) continue;
    const v = p.marketValue ?? p.holding.costBasis;
    const c = byClass.get(p.asset.assetClass) ?? { id: p.asset.assetClass, name: ASSET_CLASS_LABEL[p.asset.assetClass], amount: ZERO, share: 0, count: 0 };
    c.amount = c.amount.plus(v);
    c.count++;
    byClass.set(p.asset.assetClass, c);
    const cur = byCurrency.get(p.asset.currency) ?? { id: p.asset.currency, name: p.asset.currency, amount: ZERO, share: 0, count: 0 };
    cur.amount = cur.amount.plus(v);
    cur.count++;
    byCurrency.set(p.asset.currency, cur);
  }
  return { byClass: finalize([...byClass.values()]), byCurrency: finalize([...byCurrency.values()]) };
}
