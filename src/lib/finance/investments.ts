/**
 * 投資持有計算：移動加權平均成本法。
 * 交易依 tradeDate → tradeTime → createdAt 排序後重播，修改或刪除歷史交易時
 * 只要重新呼叫即可得到正確的後續持有與損益。
 *
 * 成本口徑（docs/FINANCIAL_RULES.md §投資）：
 * - 買入成本＝股數×價格＋手續費＋稅費（費用資本化）
 * - 賣出淨收入＝股數×價格−手續費−稅費
 * - 已實現損益＝賣出淨收入−對應的平均成本
 * - 股息／利息另計，不影響持有成本
 * 所有金額皆為資產本身的幣別；匯率影響另行計算。
 */
import type { InvestmentAsset, InvestmentTrade, PriceQuote } from "@/lib/domain/types";
import { Dec, ZERO, dec } from "@/lib/money/decimal";

export class HoldingError extends Error {
  constructor(
    public code: "oversell" | "invalid_quantity" | "invalid_split",
    public tradeId: string,
    message: string,
  ) {
    super(message);
    this.name = "HoldingError";
  }
}

export interface Holding {
  quantity: Dec;
  /** 目前剩餘持有成本 */
  costBasis: Dec;
  /** 平均成本（每單位）；未持有時為 0 */
  averageCost: Dec;
  /** 累計投入金額（所有買入成本，不扣除賣出） */
  totalInvested: Dec;
  realizedPnl: Dec;
  /** 股息＋利息淨額（扣稅後） */
  incomeReceived: Dec;
  totalFees: Dec;
  /** 每筆交易後的狀態，供歷史曲線使用 */
  timeline: Array<{ tradeId: string; date: string; quantity: Dec; costBasis: Dec; realizedPnl: Dec }>;
}

export function sortTrades<T extends Pick<InvestmentTrade, "tradeDate" | "tradeTime" | "createdAt">>(
  trades: T[],
): T[] {
  return [...trades].sort(
    (a, b) =>
      a.tradeDate.localeCompare(b.tradeDate) ||
      a.tradeTime.localeCompare(b.tradeTime) ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

export function computeHolding(trades: InvestmentTrade[]): Holding {
  let qty = ZERO;
  let cost = ZERO;
  let invested = ZERO;
  let realized = ZERO;
  let income = ZERO;
  let fees = ZERO;
  const timeline: Holding["timeline"] = [];

  for (const t of sortTrades(trades.filter((x) => !x.deletedAt))) {
    const q = dec(t.quantity);
    const price = dec(t.price);
    const fee = dec(t.fee);
    const tax = dec(t.tax);

    switch (t.type) {
      case "buy": {
        if (q.lte(0)) throw new HoldingError("invalid_quantity", t.id, "買入數量必須大於 0");
        const c = q.times(price).plus(fee).plus(tax);
        qty = qty.plus(q);
        cost = cost.plus(c);
        invested = invested.plus(c);
        fees = fees.plus(fee).plus(tax);
        break;
      }
      case "sell": {
        if (q.lte(0)) throw new HoldingError("invalid_quantity", t.id, "賣出數量必須大於 0");
        if (q.gt(qty))
          throw new HoldingError("oversell", t.id, `賣出數量 ${q.toFixed()} 超過持有數量 ${qty.toFixed()}`);
        // 全部賣出時直接帶走全部成本，避免除法尾差殘留
        const costOut = q.eq(qty) ? cost : cost.div(qty).times(q);
        const proceeds = q.times(price).minus(fee).minus(tax);
        realized = realized.plus(proceeds.minus(costOut));
        qty = qty.minus(q);
        cost = cost.minus(costOut);
        fees = fees.plus(fee).plus(tax);
        break;
      }
      case "dividend":
      case "interest": {
        income = income.plus(dec(t.grossAmount).minus(tax).minus(fee));
        fees = fees.plus(fee).plus(tax);
        break;
      }
      case "split": {
        const r = dec(t.splitRatio);
        if (r.lte(0)) throw new HoldingError("invalid_split", t.id, "分割比例必須大於 0");
        qty = qty.times(r); // 總成本不變，平均成本自動調整
        break;
      }
      case "stock_dividend": {
        if (q.lte(0)) throw new HoldingError("invalid_quantity", t.id, "配股數必須大於 0");
        qty = qty.plus(q); // 零成本取得，攤低平均成本
        break;
      }
      case "return_of_capital": {
        const amt = dec(t.grossAmount);
        if (amt.gt(cost)) {
          realized = realized.plus(amt.minus(cost));
          cost = ZERO;
        } else cost = cost.minus(amt);
        break;
      }
    }
    timeline.push({ tradeId: t.id, date: t.tradeDate, quantity: qty, costBasis: cost, realizedPnl: realized });
  }

  return {
    quantity: qty,
    costBasis: cost,
    averageCost: qty.isZero() ? ZERO : cost.div(qty),
    totalInvested: invested,
    realizedPnl: realized,
    incomeReceived: income,
    totalFees: fees,
    timeline,
  };
}

export function valuation(holding: Holding, price: Dec | null) {
  if (price === null) return { marketValue: null, unrealizedPnl: null, returnRate: null };
  const marketValue = holding.quantity.times(price);
  const unrealizedPnl = marketValue.minus(holding.costBasis);
  const returnRate = holding.costBasis.isZero() ? null : unrealizedPnl.div(holding.costBasis);
  return { marketValue, unrealizedPnl, returnRate };
}

/** 依投入金額與參考價計算可買股數（無條件捨去至交易單位） */
export function quantityFromAmount(amount: Dec, price: Dec, lotSize: Dec, fractional = false): Dec {
  if (price.lte(0)) return ZERO;
  const raw = amount.div(price);
  if (fractional) return raw.toDecimalPlaces(6, 1 /* ROUND_DOWN */);
  return raw.div(lotSize).floor().times(lotSize);
}

/** 依日期取得某時點的持有數量（股息試算用）：只計入該日（含）以前的交易 */
export function quantityOn(trades: InvestmentTrade[], date: string): Dec {
  try {
    return computeHolding(trades.filter((t) => t.tradeDate <= date)).quantity;
  } catch {
    return ZERO;
  }
}

export interface LatestPrice {
  price: Dec;
  date: string;
  source: "manual" | string;
}

/** 最新價格：手動價格與行情快取取日期較新者；都沒有回傳 null（不得以 0 代替） */
export function latestPrice(asset: InvestmentAsset, quotes: PriceQuote[] = []): LatestPrice | null {
  let best: LatestPrice | null = null;
  if (asset.manualPrice && asset.manualPriceDate && dec(asset.manualPrice).gt(0))
    best = { price: dec(asset.manualPrice), date: asset.manualPriceDate, source: "manual" };
  for (const q of quotes) {
    if (q.assetId !== asset.id || !dec(q.price).gt(0)) continue;
    if (!best || q.date > best.date) best = { price: dec(q.price), date: q.date, source: q.source };
  }
  return best;
}

export interface PositionSummary {
  asset: InvestmentAsset;
  holding: Holding | null;
  /** 交易資料有誤（例如同步後出現賣超）時的錯誤訊息 */
  error: string | null;
  price: LatestPrice | null;
  marketValue: Dec | null;
  unrealizedPnl: Dec | null;
  returnRate: Dec | null;
}

export interface PortfolioSummary {
  positions: PositionSummary[];
  /** 有價格的市值＋無價格者以成本計 */
  marketValue: Dec;
  costBasis: Dec;
  totalInvested: Dec;
  unrealizedPnl: Dec;
  realizedPnl: Dec;
  incomeReceived: Dec;
  /** 總報酬＝已實現＋未實現＋股息（費用已含在成本與淨收入內） */
  totalReturn: Dec;
  /** 總報酬 ÷ 累計投入；無投入時為 null */
  returnRate: Dec | null;
  /** 有持股但沒有價格、暫以成本計入的資產 */
  unpriced: InvestmentAsset[];
}

/** 投資組合總覽（同一幣別；跨幣別換算於 Phase 6 加入） */
export function summarizePortfolio(
  assets: InvestmentAsset[],
  trades: InvestmentTrade[],
  quotes: PriceQuote[] = [],
): PortfolioSummary {
  const byAsset = new Map<string, InvestmentTrade[]>();
  for (const t of trades) if (!t.deletedAt) byAsset.set(t.assetId, [...(byAsset.get(t.assetId) ?? []), t]);
  let mv = ZERO, cost = ZERO, invested = ZERO, unreal = ZERO, realized = ZERO, income = ZERO;
  const unpriced: InvestmentAsset[] = [];
  const positions: PositionSummary[] = [];
  for (const asset of assets) {
    if (asset.deletedAt) continue;
    let holding: Holding | null = null;
    let error: string | null = null;
    try {
      holding = computeHolding(byAsset.get(asset.id) ?? []);
    } catch (e) {
      error = e instanceof Error ? e.message : "交易資料有誤";
    }
    const price = latestPrice(asset, quotes);
    const v = holding && price ? valuation(holding, price.price) : { marketValue: null, unrealizedPnl: null, returnRate: null };
    positions.push({ asset, holding, error, price, ...v });
    if (!holding) continue;
    cost = cost.plus(holding.costBasis);
    invested = invested.plus(holding.totalInvested);
    realized = realized.plus(holding.realizedPnl);
    income = income.plus(holding.incomeReceived);
    if (v.marketValue) {
      mv = mv.plus(v.marketValue);
      unreal = unreal.plus(v.unrealizedPnl!);
    } else if (holding.quantity.gt(0)) {
      mv = mv.plus(holding.costBasis);
      unpriced.push(asset);
    }
  }
  const totalReturn = realized.plus(unreal).plus(income);
  return {
    positions,
    marketValue: mv,
    costBasis: cost,
    totalInvested: invested,
    unrealizedPnl: unreal,
    realizedPnl: realized,
    incomeReceived: income,
    totalReturn,
    returnRate: invested.isZero() ? null : totalReturn.div(invested),
    unpriced,
  };
}

/** 買入總成本＝股數×價格＋手續費＋稅費 */
export function buyTotal(t: Pick<InvestmentTrade, "quantity" | "price" | "fee" | "tax">): Dec {
  return dec(t.quantity).times(dec(t.price)).plus(dec(t.fee)).plus(dec(t.tax));
}

/** 賣出淨收入＝股數×價格−手續費−稅費 */
export function sellProceeds(t: Pick<InvestmentTrade, "quantity" | "price" | "fee" | "tax">): Dec {
  return dec(t.quantity).times(dec(t.price)).minus(dec(t.fee)).minus(dec(t.tax));
}

/** 股息／利息淨額＝配發總額−稅費−手續費 */
export function incomeNet(t: Pick<InvestmentTrade, "grossAmount" | "fee" | "tax">): Dec {
  return dec(t.grossAmount).minus(dec(t.tax)).minus(dec(t.fee));
}
