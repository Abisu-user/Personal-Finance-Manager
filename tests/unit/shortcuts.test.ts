import { describe, expect, it } from "vitest";
import {
  ShortcutError,
  buildShortcutTransaction,
  categoryChoices,
  parseRequest,
  successMessage,
  tokenFromHeader,
  type ShortcutContext,
} from "@/lib/shortcuts/core";
import { validateEntries } from "@/lib/finance/ledger";

const ctx: ShortcutContext = {
  tokenId: "t",
  scopes: ["transactions:write", "lookup:read"],
  defaultAccountId: "cash",
  accounts: [
    { id: "cash", name: "現金", type: "cash", currency: "TWD", isActive: true, isArchived: false },
    { id: "bank", name: "銀行", type: "bank", currency: "TWD", isActive: true, isArchived: false },
    { id: "card", name: "信用卡", type: "credit_card", currency: "TWD", isActive: true, isArchived: false },
    { id: "old", name: "舊帳戶", type: "bank", currency: "TWD", isActive: true, isArchived: true },
    { id: "usd", name: "美元", type: "bank", currency: "USD", isActive: true, isArchived: false },
  ],
  categories: [
    { id: "food", name: "餐飲", kind: "expense", parentId: null, isHidden: false, isArchived: false, systemKey: null },
    { id: "lunch", name: "午餐", kind: "expense", parentId: "food", isHidden: false, isArchived: false, systemKey: null },
    { id: "fee", name: "手續費", kind: "expense", parentId: null, isHidden: false, isArchived: false, systemKey: "fee" },
    { id: "hidden", name: "隱藏", kind: "expense", parentId: null, isHidden: true, isArchived: false, systemKey: null },
    { id: "salary", name: "薪資", kind: "income", parentId: null, isHidden: false, isArchived: false, systemKey: null },
    { id: "other-e", name: "其他", kind: "expense", parentId: null, isHidden: false, isArchived: false, systemKey: "expense_other" },
    { id: "other-i", name: "其他", kind: "income", parentId: null, isHidden: false, isArchived: false, systemKey: "income_other" },
  ],
};
const NOW = new Date("2026-12-13T04:05:00Z"); // 台北 12:05
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ShortcutError ? e.code : String(e);
  }
  return "ok";
};

describe("捷徑分類清單", () => {
  it("支出在前、子分類為「父／子」、收入加前綴；系統與隱藏分類不列出", () => {
    expect(categoryChoices(ctx)).toEqual({ 餐飲: "food", "餐飲／午餐": "lunch", 其他: "other-e", "收入：薪資": "salary", "收入：其他": "other-i" });
    expect(Object.keys(categoryChoices(ctx, "income"))).toEqual(["薪資", "其他"]);
  });
});

describe("捷徑請求解析", () => {
  it("金額可為數字或含千分位的字串；externalId 必填（可用 Idempotency-Key 標頭）", () => {
    expect(parseRequest({ amount: 120, category: "午餐", externalId: "a" }).amount).toBe("120");
    expect(parseRequest({ amount: "$1,250.5", category: "午餐" }, "k").externalId).toBe("k");
    expect(code(() => parseRequest({ amount: 0, externalId: "a" }))).toBe("invalid_amount");
    expect(code(() => parseRequest({ amount: "12.345", externalId: "a" }))).toBe("invalid_amount");
    expect(code(() => parseRequest({ amount: 1 }))).toBe("missing_external_id");
    expect(code(() => parseRequest("x"))).toBe("invalid_json");
    expect(code(() => parseRequest({ amount: 1, externalId: "a", date: "12/13" }))).toBe("invalid_date");
    expect(code(() => parseRequest({ amount: 1, externalId: "a", type: "buy" }))).toBe("invalid_kind");
  });
  it("Authorization 標頭", () => {
    expect(tokenFromHeader("Bearer pfm_abc")).toBe("pfm_abc");
    expect(tokenFromHeader("pfm_abc")).toBe("pfm_abc");
    expect(tokenFromHeader(null)).toBeNull();
  });
});

describe("捷徑建立交易", () => {
  const build = (body: Record<string, unknown>) => buildShortcutTransaction(ctx, parseRequest({ externalId: "x", ...body }), NOW);

  it("支出：預設帳戶、現在時間（台北）、名稱預設為分類名", () => {
    const tx = build({ amount: 120, category: "餐飲／午餐" });
    expect(tx).toMatchObject({ kind: "expense", title: "午餐", occurredDate: "2026-12-13", occurredAt: "2026-12-13T12:05:00+08:00" });
    expect(tx.entries.map((e) => [e.role, e.accountId ?? e.categoryId, e.amount])).toEqual([
      ["account", "cash", "-120"],
      ["expense", "lunch", "120"],
    ]);
    expect(() => validateEntries("expense", tx.entries)).not.toThrow();
    expect(successMessage(tx, false)).toBe("已記帳：午餐 $120（餐飲／午餐，現金）");
    expect(successMessage(tx, true)).toContain("沒有重複記帳");
  });

  it("收入：「收入：」前綴、指定帳戶與日期", () => {
    const tx = build({ amount: "50000", category: "收入：薪資", account: "銀行", date: "2026-12-05", time: "09:30", title: "十二月薪水" });
    expect(tx).toMatchObject({ kind: "income", title: "十二月薪水", occurredAt: "2026-12-05T09:30:00+08:00" });
    expect(tx.entries[0]).toMatchObject({ accountId: "bank", amount: "50000" });
    expect(successMessage(tx, false)).toBe("已記收入：十二月薪水 $50,000（薪資，銀行）");
  });

  it("同名分類：用 type 區分，否則要求改用清單", () => {
    expect(code(() => build({ amount: 1, category: "其他" }))).toBe("ambiguous_category");
    expect(build({ amount: 1, category: "其他", type: "income" }).kind).toBe("income");
    expect(build({ amount: 1, categoryId: "other-e" }).kind).toBe("expense");
    expect(code(() => build({ amount: 1, category: "不存在" }))).toBe("unknown_category");
    expect(code(() => build({ amount: 1, category: "薪資", type: "expense" }))).toBe("unknown_category");
  });

  it("帳戶：封存、找不到、未設定預設", () => {
    expect(code(() => build({ amount: 1, category: "午餐", account: "舊帳戶" }))).toBe("unknown_account");
    expect(code(() => build({ amount: 1, category: "午餐", accountId: "nope" }))).toBe("unknown_account");
    const noDefault = { ...ctx, defaultAccountId: null };
    expect(code(() => buildShortcutTransaction(noDefault, parseRequest({ amount: 1, category: "午餐", externalId: "x" }), NOW))).toBe("no_default_account");
  });

  it("轉帳與繳卡費；不同幣別拒絕", () => {
    const t = build({ type: "transfer", amount: 1000, account: "銀行", toAccount: "現金" });
    expect(t.kind).toBe("transfer");
    expect(successMessage(t, false)).toBe("已記轉帳：銀行 → 現金 $1,000");
    expect(build({ type: "transfer", amount: 1000, account: "銀行", toAccount: "信用卡" }).kind).toBe("card_payment");
    expect(code(() => build({ type: "transfer", amount: 1, account: "銀行", toAccount: "美元" }))).toBe("invalid_request");
    expect(code(() => build({ type: "transfer", amount: 1, account: "銀行", toAccount: "銀行" }))).toBe("invalid_request");
  });
});
