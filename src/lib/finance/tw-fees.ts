/**
 * 台股交易費用（預設值，使用者每筆都可以修改）：
 * - 手續費＝成交金額 × 0.1425% × 折扣，無條件捨去到元；整股與零股各有最低手續費。
 * - 證交稅（只在賣出時收）：股票 0.3%、ETF 0.1%，無條件捨去到元。
 * 不處理當沖減半、債券 ETF 免稅等特殊情況，需要時請手動修改。
 */
import type { AssetClass, BrokerFeeSettings } from "@/lib/domain/types";
import { Dec, ZERO, dec } from "@/lib/money/decimal";

export const TW_FEE_RATE = dec("0.001425");
export const TW_LOT_SIZE = 1000;

export const DEFAULT_BROKER: BrokerFeeSettings = { discount: "1", minFee: "20", oddLotMinFee: "1" };

export function brokerOrDefault(b: BrokerFeeSettings | undefined): BrokerFeeSettings {
  return { ...DEFAULT_BROKER, ...(b ?? {}) };
}

/** 一筆委託是否為零股（不足一張） */
export function isOddLot(quantity: Dec): boolean {
  return quantity.lt(TW_LOT_SIZE);
}

export function twCommission(amount: Dec, quantity: Dec, broker: BrokerFeeSettings): Dec {
  if (amount.lte(0)) return ZERO;
  const fee = amount.times(TW_FEE_RATE).times(dec(broker.discount)).floor();
  const min = dec(isOddLot(quantity) ? broker.oddLotMinFee : broker.minFee);
  return fee.lt(min) ? min : fee;
}

export function twSellTaxRate(assetClass: AssetClass): Dec {
  return assetClass === "etf" ? dec("0.001") : dec("0.003");
}

export function twSellTax(amount: Dec, assetClass: AssetClass): Dec {
  if (amount.lte(0)) return ZERO;
  return amount.times(twSellTaxRate(assetClass)).floor();
}

/** 「N 張 M 股」顯示 */
export function lotLabel(quantity: Dec): string {
  const q = quantity.floor();
  const lots = q.div(TW_LOT_SIZE).floor();
  const odd = q.minus(lots.times(TW_LOT_SIZE));
  if (lots.isZero()) return `${odd.toFixed()} 股（零股）`;
  return odd.isZero() ? `${lots.toFixed()} 張` : `${lots.toFixed()} 張 ${odd.toFixed()} 股`;
}

/** 持股顯示：滿一張顯示「N 張 M 股」，不足一張只顯示股數 */
export function holdingLabel(quantity: Dec): string {
  return quantity.lt(TW_LOT_SIZE) ? `${quantity.toFixed()} 股` : lotLabel(quantity);
}
