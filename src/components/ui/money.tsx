import { formatMoney } from "@/lib/money/decimal";
import type Decimal from "decimal.js";

export function Money({
  value,
  currency = "TWD",
  tone = "plain",
  signed,
  className = "",
}: {
  value: Decimal.Value;
  currency?: string;
  tone?: "plain" | "income" | "expense" | "pnl";
  signed?: boolean;
  className?: string;
}) {
  const str = formatMoney(value, currency, { signed });
  const n = typeof value === "object" ? value : null;
  let color = "";
  if (tone === "income") color = "text-income";
  else if (tone === "expense") color = "text-expense";
  else if (tone === "pnl") {
    const neg = n ? (n as Decimal).isNegative() : String(value).startsWith("-");
    color = neg ? "text-loss" : "text-gain";
  }
  return <span className={`num ${color} ${className}`}>{str}</span>;
}
