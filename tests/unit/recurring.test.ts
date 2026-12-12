import { describe, expect, it } from "vitest";
import type { InstallmentPlan, RecurringRule } from "@/lib/domain/types";
import {
  describeSchedule,
  dueOccurrences,
  installmentProgress,
  installmentSchedule,
  nextOccurrence,
  occurrenceDate,
} from "@/lib/finance/recurring";
import { stableUuid } from "@/lib/utils/id";

const rule = (p: Partial<RecurringRule>) =>
  ({ startDate: "2026-01-31", frequency: "monthly", interval: 1, endDate: null, lastHandledDate: null, ...p }) as RecurringRule;

describe("重複交易日期", () => {
  it("每月 31 日：月底校正且不漂移（含閏年）", () => {
    const r = rule({});
    expect([0, 1, 2, 3].map((n) => occurrenceDate(r, n))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    const leap = rule({ startDate: "2028-01-31" });
    expect(occurrenceDate(leap, 1)).toBe("2028-02-29");
  });

  it("每年 2/29 在非閏年取 2/28", () => {
    const r = rule({ startDate: "2028-02-29", frequency: "yearly" });
    expect([0, 1, 4].map((n) => occurrenceDate(r, n))).toEqual(["2028-02-29", "2029-02-28", "2032-02-29"]);
  });

  it("每日、每 2 週、跨年", () => {
    expect(occurrenceDate(rule({ startDate: "2026-12-30", frequency: "daily" }), 3)).toBe("2027-01-02");
    expect(occurrenceDate(rule({ startDate: "2026-12-16", frequency: "weekly", interval: 2 }), 2)).toBe("2027-01-13");
  });

  it("補產生：很久沒開 App 時補齊到今天，已處理的不重複，超過結束日不產生", () => {
    const r = rule({ startDate: "2026-09-05" });
    expect(dueOccurrences(r, "2026-12-12")).toEqual(["2026-09-05", "2026-10-05", "2026-11-05", "2026-12-05"]);
    expect(dueOccurrences({ ...r, lastHandledDate: "2026-11-05" }, "2026-12-12")).toEqual(["2026-12-05"]);
    expect(dueOccurrences({ ...r, lastHandledDate: "2026-12-05" }, "2026-12-12")).toEqual([]);
    expect(dueOccurrences({ ...r, endDate: "2026-10-31" }, "2026-12-12")).toEqual(["2026-09-05", "2026-10-05"]);
    expect(dueOccurrences(rule({ startDate: "2027-01-01" }), "2026-12-12")).toEqual([]);
  });

  it("補產生有上限", () => {
    expect(dueOccurrences(rule({ startDate: "2020-01-01", frequency: "daily" }), "2026-12-12", 50)).toHaveLength(50);
  });

  it("下一次日期", () => {
    const r = rule({ startDate: "2026-09-05" });
    expect(nextOccurrence(r, "2026-12-12")).toBe("2027-01-05");
    expect(nextOccurrence({ ...r, lastHandledDate: "2027-01-05" }, "2026-12-12")).toBe("2027-02-05");
    expect(nextOccurrence({ ...r, endDate: "2026-12-31" }, "2026-12-12")).toBeNull();
  });

  it("說明文字", () => {
    expect(describeSchedule(rule({ startDate: "2026-01-05" }))).toBe("每月 5 日");
    expect(describeSchedule(rule({ startDate: "2026-12-16", frequency: "weekly" }))).toBe("每週三");
    expect(describeSchedule(rule({ startDate: "2026-12-16", frequency: "weekly", interval: 2 }))).toBe("每 2 週三");
  });
});

describe("分期付款", () => {
  const plan = (p: Partial<InstallmentPlan> = {}) =>
    ({ totalAmount: "10000", periods: 3, fee: "100", firstDate: "2026-01-31", generatedPeriods: 0, status: "active", ...p }) as InstallmentPlan;

  it("每期取整數，尾差放最後一期；日期月底校正", () => {
    const s = installmentSchedule(plan());
    expect(s.map((x) => x.principal.toFixed())).toEqual(["3333", "3333", "3334"]);
    expect(s.map((x) => x.fee.toFixed())).toEqual(["33", "33", "34"]);
    expect(s.map((x) => x.date)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    const total = s.reduce((a, x) => a.plus(x.total), s[0].total.minus(s[0].total));
    expect(total.toFixed()).toBe("10100");
  });

  it("美元分期保留兩位小數", () => {
    const s = installmentSchedule(plan({ totalAmount: "100", fee: "0" }), "USD");
    expect(s.map((x) => x.principal.toFixed())).toEqual(["33.33", "33.33", "33.34"]);
  });

  it("進度：已付期數、剩餘金額、下一期；取消後不再有剩餘", () => {
    const p = installmentProgress(plan({ generatedPeriods: 1 }));
    expect(p.paidPeriods).toBe(1);
    expect(p.remainingPeriods).toBe(2);
    expect(p.remainingAmount.toFixed()).toBe("6734");
    expect(p.next?.n).toBe(2);
    const c = installmentProgress(plan({ generatedPeriods: 1, status: "cancelled" }));
    expect(c.remainingPeriods).toBe(0);
    expect(c.next).toBeNull();
  });
});

describe("固定 ID", () => {
  it("同一個 key 永遠得到同一個 UUID，不同 key 不同", () => {
    const a = stableUuid("recurring:r1:2026-12-05");
    expect(a).toBe(stableUuid("recurring:r1:2026-12-05"));
    expect(a).not.toBe(stableUuid("recurring:r1:2027-01-05"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
