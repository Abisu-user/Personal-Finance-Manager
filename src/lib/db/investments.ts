/**
 * 投資資料存取：資產與投資交易。
 *
 * 買入、賣出、股息會同時建立一筆一般交易（現金流），兩者互相指向
 * （investmentTrade.transactionId ↔ transaction.investmentTradeId），
 * 並在同一個 Dexie transaction 內寫入，避免只寫了一半。
 * 投資頁只讀投資交易；收支統計只讀一般交易，不會重複計算。
 *
 * 每次新增、修改、刪除都會重播該資產的全部交易驗證（例如不可賣超）。
 */
import type {
  InvestmentAsset,
  InvestmentTrade,
  Transaction,
  TransactionEntry,
  TradeType,
} from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { enqueue, newRecordBase } from "@/lib/db/repository";
import { HoldingError, buyTotal, computeHolding, incomeNet, sellProceeds } from "@/lib/finance/investments";
import { buildIncomeEntries, buildInvestmentCashEntries, validateEntries } from "@/lib/finance/ledger";
import { dec, isValidDecimal, toStr } from "@/lib/money/decimal";
import { stableUuid, uuid } from "@/lib/utils/id";
import { localDate, localTime, nowISO, toOccurredAt } from "@/lib/utils/time";

// ------------------------------------------------------------------ 資產

export interface AssetInput {
  assetClass: "stock" | "etf";
  symbol: string;
  name: string;
  /** 上市 TWSE／上櫃 TPEx（代號查詢得知；空白表示未知） */
  exchange?: string;
}

function normalizeSymbol(s: string) {
  return s.trim().toUpperCase();
}

export async function createAsset(db: FinanceDB, input: AssetInput): Promise<InvestmentAsset> {
  const symbol = normalizeSymbol(input.symbol);
  const name = input.name.trim();
  if (!symbol) throw new Error("請輸入股票代號");
  if (!name) throw new Error("請輸入名稱");
  const asset: InvestmentAsset = {
    ...newRecordBase(),
    id: uuid(),
    assetClass: input.assetClass,
    symbol,
    name,
    market: "TW",
    exchange: input.exchange ?? "",
    currency: "TWD",
    priceScale: 2,
    quantityScale: 0,
    isArchived: false,
    manualPrice: null,
    manualPriceDate: null,
  };
  await db.transaction("rw", db.investmentAssets, db.syncQueue, async () => {
    const dup = (await db.investmentAssets.toArray()).find((a) => !a.deletedAt && a.symbol === symbol && a.market === "TW");
    if (dup) throw new Error(`已經有 ${symbol}（${dup.name}）`);
    await db.investmentAssets.add(asset);
    await enqueue(db, "investmentAssets", asset, "upsert");
  });
  return asset;
}

export async function updateAsset(
  db: FinanceDB,
  id: string,
  patch: Partial<Pick<InvestmentAsset, "name" | "symbol" | "assetClass" | "exchange" | "isArchived" | "manualPrice" | "manualPriceDate">>,
) {
  await db.transaction("rw", db.investmentAssets, db.syncQueue, async () => {
    const cur = await db.investmentAssets.get(id);
    if (!cur || cur.deletedAt) throw new Error("找不到投資資產");
    const next: InvestmentAsset = { ...cur, ...patch, revision: cur.revision + 1, updatedAt: nowISO() };
    next.symbol = normalizeSymbol(next.symbol);
    next.name = next.name.trim();
    if (!next.symbol || !next.name) throw new Error("代號與名稱不可空白");
    const dup = (await db.investmentAssets.toArray()).find((a) => !a.deletedAt && a.id !== id && a.symbol === next.symbol && a.market === next.market);
    if (dup) throw new Error(`已經有 ${next.symbol}（${dup.name}）`);
    await db.investmentAssets.put(next);
    await enqueue(db, "investmentAssets", next, "upsert");
  });
}

/** 手動更新價格（不得為 0 或負數） */
export async function setManualPrice(db: FinanceDB, id: string, price: string, date = localDate()) {
  if (!isValidDecimal(price) || !dec(price).gt(0)) throw new Error("請輸入大於 0 的價格");
  await updateAsset(db, id, { manualPrice: toStr(dec(price)), manualPriceDate: date });
}

/** 刪除資產：仍有交易紀錄時不可刪除（請先刪除交易，或封存） */
export async function deleteAsset(db: FinanceDB, id: string) {
  await db.transaction("rw", db.investmentAssets, db.investmentTrades, db.syncQueue, async () => {
    const cur = await db.investmentAssets.get(id);
    if (!cur || cur.deletedAt) return;
    const used = (await db.investmentTrades.where("assetId").equals(id).toArray()).filter((t) => !t.deletedAt).length;
    if (used > 0) throw new Error(`這檔有 ${used} 筆交易紀錄，只能封存不能刪除`);
    const now = nowISO();
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.investmentAssets.put(next);
    await enqueue(db, "investmentAssets", next, "delete");
  });
}

// ------------------------------------------------------------------ 交易

export interface TradeInput {
  assetId: string;
  type: Extract<TradeType, "buy" | "sell" | "dividend" | "split" | "stock_dividend">;
  tradeDate: string;
  /** HH:mm 或 HH:mm:ss；省略時用現在時間（同日排序用） */
  tradeTime?: string;
  quantity?: string;
  price?: string;
  fee?: string;
  tax?: string;
  grossAmount?: string;
  splitRatio?: string | null;
  /** null＝不影響任何帳戶（例如補記原本就有的持股） */
  cashAccountId: string | null;
  note?: string;
}

/** 與交易一起寫入的一般交易額外欄位（定期定額、轉換用） */
export interface TradeLink {
  tradeId?: string;
  transactionId?: string;
  externalId?: string | null;
  recurringRuleId?: string | null;
  source?: Transaction["source"];
}

const nonNeg = (v: string | undefined, field: string) => {
  const s = (v ?? "0").trim() || "0";
  if (!isValidDecimal(s) || dec(s).lt(0)) throw new Error(`${field}格式錯誤`);
  return toStr(dec(s));
};
const pos = (v: string | undefined, field: string) => {
  const s = nonNeg(v, field);
  if (!dec(s).gt(0)) throw new Error(`請輸入${field}`);
  return s;
};

function normalizeTrade(input: TradeInput) {
  const time = input.tradeTime ?? `${localTime()}:${String(new Date().getSeconds()).padStart(2, "0")}`;
  const base = {
    assetId: input.assetId,
    type: input.type,
    tradeDate: input.tradeDate,
    tradeTime: time.length === 5 ? `${time}:00` : time,
    quantity: "0",
    price: "0",
    fee: "0",
    tax: "0",
    grossAmount: "0",
    splitRatio: null as string | null,
    cashAccountId: input.cashAccountId,
    note: (input.note ?? "").trim(),
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.tradeDate)) throw new Error("請選擇日期");
  switch (input.type) {
    case "buy":
    case "sell":
      return {
        ...base,
        quantity: pos(input.quantity, "股數"),
        price: pos(input.price, "成交價格"),
        fee: nonNeg(input.fee, "手續費"),
        tax: nonNeg(input.tax, "稅費"),
      };
    case "dividend":
      return {
        ...base,
        quantity: nonNeg(input.quantity, "持有股數"),
        price: nonNeg(input.price, "每股配息"),
        grossAmount: pos(input.grossAmount, "配息總額"),
        fee: nonNeg(input.fee, "手續費"),
        tax: nonNeg(input.tax, "稅費"),
      };
    case "split":
      return { ...base, splitRatio: pos(input.splitRatio ?? undefined, "分割比例"), cashAccountId: null };
    case "stock_dividend":
      return { ...base, quantity: pos(input.quantity, "配股數"), cashAccountId: null };
  }
}

const TRADE_LABEL: Record<TradeInput["type"], string> = {
  buy: "買入",
  sell: "賣出",
  dividend: "股息",
  split: "分割",
  stock_dividend: "配股",
};

/** 投資交易對應的一般交易（現金流）；不影響帳戶的交易回傳 null */
async function cashFlow(
  db: FinanceDB,
  asset: InvestmentAsset,
  t: InvestmentTrade,
): Promise<{ kind: Transaction["kind"]; title: string; entries: TransactionEntry[] } | null> {
  if (!t.cashAccountId) return null;
  if (t.type !== "buy" && t.type !== "sell" && t.type !== "dividend") return null;
  const acc = await db.accounts.get(t.cashAccountId);
  if (!acc || acc.deletedAt) throw new Error("找不到付款／入帳帳戶");
  if (acc.currency !== asset.currency) throw new Error("帳戶幣別與股票幣別不同（外幣功能尚未開放）");
  const title = `${TRADE_LABEL[t.type]} ${asset.symbol} ${asset.name}`;
  if (t.type === "buy")
    return { kind: "investment_buy", title, entries: buildInvestmentCashEntries({ accountId: acc.id, amount: toStr(buyTotal(t)), currency: acc.currency, direction: "out" }) };
  if (t.type === "sell") {
    const net = sellProceeds(t);
    if (net.lt(0)) throw new Error("手續費與稅費超過成交金額");
    return { kind: "investment_sell", title, entries: buildInvestmentCashEntries({ accountId: acc.id, amount: toStr(net), currency: acc.currency, direction: "in" }) };
  }
  const net = incomeNet(t);
  if (!net.gt(0)) throw new Error("實際入帳金額必須大於 0");
  const cats = await db.categories.toArray();
  const cat =
    cats.find((c) => !c.deletedAt && c.kind === "income" && c.systemKey === "dividend") ??
    cats.find((c) => !c.deletedAt && c.kind === "income" && c.systemKey === "investment_income");
  if (!cat) throw new Error("找不到「股息」收入分類");
  return { kind: "dividend", title, entries: buildIncomeEntries({ accountId: acc.id, categoryId: cat.id, amount: toStr(net), currency: acc.currency }) };
}

function checkReplay(trades: InvestmentTrade[]) {
  try {
    computeHolding(trades);
  } catch (e) {
    if (e instanceof HoldingError) {
      const bad = trades.find((t) => t.id === e.tradeId);
      throw new Error(bad ? `${bad.tradeDate} 的${TRADE_LABEL[bad.type as TradeInput["type"]] ?? "交易"}：${e.message}` : e.message);
    }
    throw e;
  }
}

function tradeTables(db: FinanceDB) {
  return [db.investmentAssets, db.investmentTrades, db.transactions, db.accounts, db.categories, db.syncQueue];
}

/**
 * 新增或修改一筆投資交易（existingId 有值＝修改），連同對應的一般交易。
 * 修改歷史交易後，持有數量、平均成本與損益會依日期重新計算。
 */
export async function saveTrade(db: FinanceDB, input: TradeInput, existingId?: string, link: TradeLink = {}): Promise<InvestmentTrade> {
  const data = normalizeTrade(input);
  return db.transaction("rw", tradeTables(db), async () => {
    const asset = await db.investmentAssets.get(data.assetId);
    if (!asset || asset.deletedAt) throw new Error("找不到投資資產");
    const cur = existingId ? await db.investmentTrades.get(existingId) : undefined;
    if (existingId && (!cur || cur.deletedAt)) throw new Error("找不到這筆投資交易");
    if (cur && cur.assetId !== data.assetId) throw new Error("不能把交易改到其他股票");
    const now = nowISO();
    const trade: InvestmentTrade = cur
      ? { ...cur, ...data, revision: cur.revision + 1, updatedAt: now }
      : { ...newRecordBase(now), id: link.tradeId ?? uuid(), ...data, transactionId: null };
    if (!cur && (await db.investmentTrades.get(trade.id))) throw new Error("這筆交易已經存在（重複提交）");

    const others = (await db.investmentTrades.where("assetId").equals(asset.id).toArray()).filter((t) => !t.deletedAt && t.id !== trade.id);
    checkReplay([...others, trade]);

    // 對應的一般交易：新增、更新或移除
    const flow = await cashFlow(db, asset, trade);
    const linked = trade.transactionId ? await db.transactions.get(trade.transactionId) : undefined;
    if (flow) {
      validateEntries(flow.kind, flow.entries);
      const common = {
        kind: flow.kind,
        title: flow.title,
        occurredAt: toOccurredAt(trade.tradeDate, trade.tradeTime),
        occurredDate: trade.tradeDate,
        entries: flow.entries,
        note: trade.note,
      };
      let tx: Transaction;
      if (linked && !linked.deletedAt) {
        tx = { ...linked, ...common, revision: linked.revision + 1, updatedAt: now };
      } else if (linked) {
        tx = { ...linked, ...common, deletedAt: null, revision: linked.revision + 1, updatedAt: now };
      } else {
        tx = {
          ...newRecordBase(now),
          id: link.transactionId ?? uuid(),
          ...common,
          fxRate: null,
          tagIds: [],
          investmentTradeId: trade.id,
          recurringRuleId: link.recurringRuleId ?? null,
          installmentPlanId: null,
          refundOfId: null,
          externalId: link.externalId ?? null,
          source: link.source ?? "app",
        };
        if (tx.externalId && (await db.transactions.where("externalId").equals(tx.externalId).first()))
          throw new Error("這筆交易已經存在（重複提交）");
      }
      await db.transactions.put(tx);
      await enqueue(db, "transactions", tx, "upsert");
      trade.transactionId = tx.id;
    } else if (linked && !linked.deletedAt) {
      const gone = { ...linked, deletedAt: now, updatedAt: now, revision: linked.revision + 1 };
      await db.transactions.put(gone);
      await enqueue(db, "transactions", gone, "delete");
    }

    await db.investmentTrades.put(trade);
    await enqueue(db, "investmentTrades", trade, "upsert");
    return trade;
  });
}

/** 刪除投資交易（軟刪除），連同對應的一般交易。刪除後若造成賣超會被擋下。 */
export async function deleteTrade(db: FinanceDB, id: string) {
  await db.transaction("rw", tradeTables(db), async () => {
    const cur = await db.investmentTrades.get(id);
    if (!cur || cur.deletedAt) return;
    const others = (await db.investmentTrades.where("assetId").equals(cur.assetId).toArray()).filter((t) => !t.deletedAt && t.id !== id);
    checkReplay(others);
    const now = nowISO();
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.investmentTrades.put(next);
    await enqueue(db, "investmentTrades", next, "delete");
    const linked = cur.transactionId ? await db.transactions.get(cur.transactionId) : undefined;
    if (linked && !linked.deletedAt) {
      const gone = { ...linked, deletedAt: now, updatedAt: now, revision: linked.revision + 1 };
      await db.transactions.put(gone);
      await enqueue(db, "transactions", gone, "delete");
    }
  });
}

/**
 * 把一筆「支出」改記為投資買入（例如原本把定期定額記成支出）：
 * 原支出軟刪除，同時建立買入紀錄與對應的現金流，全部在同一個 transaction 內完成。
 */
export async function convertExpenseToBuy(db: FinanceDB, transactionId: string, input: TradeInput): Promise<InvestmentTrade> {
  if (input.type !== "buy") throw new Error("只能轉成買入");
  return db.transaction("rw", tradeTables(db), async () => {
    const cur = await db.transactions.get(transactionId);
    if (!cur || cur.deletedAt || cur.kind !== "expense" || cur.investmentTradeId) throw new Error("只能轉換一般支出");
    const now = nowISO();
    const gone: Transaction = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.transactions.put(gone);
    await enqueue(db, "transactions", gone, "delete");
    return saveTrade(db, { ...input, note: input.note ?? cur.note }, undefined, { recurringRuleId: cur.recurringRuleId });
  });
}

/** 定期定額每一期的固定 ID：兩台裝置確認同一期時會合併成同一筆 */
export function recurringTradeLink(ruleId: string, date: string): TradeLink {
  const key = `recurring:${ruleId}:${date}`;
  return {
    tradeId: stableUuid(`recurring-trade:${ruleId}:${date}`),
    transactionId: stableUuid(key),
    externalId: key,
    recurringRuleId: ruleId,
    source: "recurring",
  };
}
