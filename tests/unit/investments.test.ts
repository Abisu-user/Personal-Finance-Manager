import { describe, expect, it } from "vitest";
import type { InvestmentTrade, TradeType } from "@/lib/domain/types";
import { HoldingError, computeHolding, quantityFromAmount, valuation } from "@/lib/finance/investments";
import { dec } from "@/lib/money/decimal";

let n = 0;
function trade(type: TradeType, date: string, p: Partial<InvestmentTrade> = {}): InvestmentTrade {
  n++;
  return {
    id: `tr${n}`, createdAt: `2026-01-01T00:00:${String(n).padStart(2, "0")}Z`, updatedAt: "", revision: 1,
    syncedRevision: null, deletedAt: null, assetId: "0050", type, tradeDate: date, tradeTime: "09:00:00",
    quantity: "0", price: "0", fee: "0", tax: "0", grossAmount: "0", splitRatio: null,
    cashAccountId: null, transactionId: null, note: "", ...p,
  };
}

describe("移動加權平均成本", () => {
  const b1 = trade("buy", "2026-01-02", { quantity: "10", price: "100" });
  const b2 = trade("buy", "2026-02-02", { quantity: "10", price: "120" });

  it("規格範例：平均成本 110、持有成本 2,200", () => {
    const h = computeHolding([b1, b2]);
    expect(h.quantity.toFixed()).toBe("20");
    expect(h.costBasis.toFixed()).toBe("2200");
    expect(h.averageCost.toFixed()).toBe("110");
  });

  it("部分賣出：扣除對應成本，已實現損益正確", () => {
    const s = trade("sell", "2026-03-01", { quantity: "5", price: "130", fee: "10", tax: "2" });
    const h = computeHolding([b1, b2, s]);
    expect(h.quantity.toFixed()).toBe("15");
    expect(h.costBasis.toFixed()).toBe("1650");
    expect(h.realizedPnl.toFixed()).toBe("88"); // 650-12-550
    expect(h.totalInvested.toFixed()).toBe("2200");
  });

  it("全部賣出：持有歸零且無成本殘留", () => {
    const b3 = trade("buy", "2026-01-03", { quantity: "3", price: "33.33" });
    const s = trade("sell", "2026-03-01", { quantity: "3", price: "40" });
    const h = computeHolding([b3, s]);
    expect(h.quantity.isZero()).toBe(true);
    expect(h.costBasis.isZero()).toBe(true);
    expect(h.realizedPnl.toFixed()).toBe("20.01");
  });

  it("不能賣超過持有", () => {
    expect(() => computeHolding([b1, trade("sell", "2026-03-01", { quantity: "11", price: "1" })])).toThrow(HoldingError);
  });

  it("修改歷史交易後重新計算（順序不依輸入）", () => {
    const s = trade("sell", "2026-01-15", { quantity: "10", price: "110" });
    const h = computeHolding([b2, s, b1]); // s 在 b2 之前
    expect(h.realizedPnl.toFixed()).toBe("100");
    expect(h.averageCost.toFixed()).toBe("120");
  });

  it("買入手續費計入成本", () => {
    const h = computeHolding([trade("buy", "2026-01-02", { quantity: "1000", price: "50", fee: "71" })]);
    expect(h.costBasis.toFixed()).toBe("50071");
  });

  it("股息不影響成本也不重複計算", () => {
    const d = trade("dividend", "2026-04-01", { grossAmount: "200", tax: "0" });
    const h = computeHolding([b1, b2, d]);
    expect(h.costBasis.toFixed()).toBe("2200");
    expect(h.incomeReceived.toFixed()).toBe("200");
  });

  it("股票分割不改變總持有成本", () => {
    const sp = trade("split", "2026-05-01", { splitRatio: "4" });
    const h = computeHolding([b1, b2, sp]);
    expect(h.quantity.toFixed()).toBe("80");
    expect(h.costBasis.toFixed()).toBe("2200");
    expect(h.averageCost.toFixed()).toBe("27.5");
  });

  it("未實現損益＝市值−持有成本", () => {
    const v = valuation(computeHolding([b1, b2]), dec("130"));
    expect(v.marketValue!.toFixed()).toBe("2600");
    expect(v.unrealizedPnl!.toFixed()).toBe("400");
    expect(valuation(computeHolding([b1]), null).marketValue).toBeNull();
  });

  it("依投入金額計算股數", () => {
    expect(quantityFromAmount(dec("10000"), dec("100"), dec("1")).toFixed()).toBe("100");
    expect(quantityFromAmount(dec("150000"), dec("100"), dec("1000")).toFixed()).toBe("1000");
    expect(quantityFromAmount(dec("100"), dec("187.3"), dec("1"), true).toFixed()).toBe("0.533902");
  });
});
