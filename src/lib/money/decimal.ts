import Decimal from "decimal.js";

/** 財務計算專用的 Decimal：40 位有效數字，四捨五入採 ROUND_HALF_UP */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export const ZERO = new D(0);

export function dec(value: Decimal.Value | null | undefined): Dec {
  if (value === null || value === undefined || value === "") return ZERO;
  return new D(value);
}

/** 轉回儲存用字串（不帶多餘的尾數 0，不使用科學記號） */
export function toStr(value: Dec): string {
  const s = value.toFixed();
  return s === "-0" ? "0" : s;
}

export function sum(values: Iterable<Decimal.Value>): Dec {
  let total = ZERO;
  for (const v of values) total = total.plus(dec(v));
  return total;
}

/** 驗證使用者輸入是否為合法的十進位數字字串 */
export function isValidDecimal(input: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(input.trim());
}

/** 只在顯示時四捨五入；不得用於回存原始資料 */
export function roundForDisplay(value: Decimal.Value, scale: number): string {
  return toStr(dec(value).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP));
}

const CURRENCY_SCALE: Record<string, number> = {
  TWD: 0,
  JPY: 0,
  USD: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
};

export function currencyScale(currency: string): number {
  return CURRENCY_SCALE[currency] ?? 2;
}

export function formatMoney(
  value: Decimal.Value,
  currency = "TWD",
  opts: { signed?: boolean; scale?: number } = {},
): string {
  const d = dec(value);
  const scale = opts.scale ?? currencyScale(currency);
  const abs = d.abs().toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  const [intPart, frac] = abs.toFixed(scale).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const body = frac ? `${grouped}.${frac}` : grouped;
  const sign = d.isNegative() && !abs.isZero() ? "-" : opts.signed && d.isPositive() && !d.isZero() ? "+" : "";
  const prefix = currency === "TWD" ? "$" : `${currency} `;
  return `${sign}${prefix}${body}`;
}
