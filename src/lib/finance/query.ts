/**
 * 交易搜尋、篩選、排序與使用統計。純函式，只使用本機資料，離線可用。
 */
import type { Account, Category, Tag, Transaction, TransactionKind } from "@/lib/domain/types";
import { displayAmount } from "@/lib/finance/ledger";
import { dec } from "@/lib/money/decimal";

export type KindFilter = "all" | "income" | "expense" | "transfer" | "investment";

export const KIND_GROUPS: Record<Exclude<KindFilter, "all">, ReadonlySet<TransactionKind>> = {
  income: new Set(["income", "dividend"]),
  expense: new Set(["expense", "refund"]),
  transfer: new Set(["transfer", "card_payment", "fx_exchange", "balance_adjustment"]),
  investment: new Set(["investment_buy", "investment_sell", "dividend"]),
};

export type SortKey = "date_desc" | "date_asc" | "amount_desc" | "amount_asc" | "created_desc";

export interface TransactionCriteria {
  kind: KindFilter;
  query: string;
  /** 分類（選父分類時一併包含其子分類） */
  categoryIds: string[];
  accountIds: string[];
  tagIds: string[];
  currencies: string[];
  /** 金額區間（以列表顯示金額的絕對值比較，含端點） */
  minAmount: string;
  maxAmount: string;
}

export const EMPTY_CRITERIA: TransactionCriteria = {
  kind: "all",
  query: "",
  categoryIds: [],
  accountIds: [],
  tagIds: [],
  currencies: [],
  minAmount: "",
  maxAmount: "",
};

/** 進階篩選（不含種類、搜尋字）啟用的條件數 */
export function activeFilterCount(c: TransactionCriteria): number {
  return (
    (c.categoryIds.length ? 1 : 0) +
    (c.accountIds.length ? 1 : 0) +
    (c.tagIds.length ? 1 : 0) +
    (c.currencies.length ? 1 : 0) +
    (c.minAmount || c.maxAmount ? 1 : 0)
  );
}

export interface Lookups {
  categories: Map<string, Category>;
  accounts: Map<string, Account>;
  tags: Map<string, Tag>;
}

export function txCategoryIds(t: Transaction): string[] {
  return [...new Set(t.entries.filter((e) => e.role !== "account" && e.categoryId).map((e) => e.categoryId!))];
}

export function txAccountIds(t: Transaction): string[] {
  return [...new Set(t.entries.filter((e) => e.role === "account" && e.accountId).map((e) => e.accountId!))];
}

/** 把選取的分類展開為「本身＋子分類」 */
export function expandCategoryIds(ids: string[], categories: Iterable<Category>): Set<string> {
  const set = new Set(ids);
  for (const c of categories) if (c.parentId && set.has(c.parentId)) set.add(c.id);
  return set;
}

function searchText(t: Transaction, lk: Lookups): string {
  const parts = [t.title, t.note];
  for (const id of txCategoryIds(t)) {
    const c = lk.categories.get(id);
    if (!c) continue;
    parts.push(c.name);
    if (c.parentId) parts.push(lk.categories.get(c.parentId)?.name ?? "");
  }
  for (const id of txAccountIds(t)) parts.push(lk.accounts.get(id)?.name ?? "");
  for (const id of t.tagIds) parts.push(lk.tags.get(id)?.name ?? "");
  return parts.join("\n").toLowerCase();
}

export function filterTransactions(txs: Transaction[], c: TransactionCriteria, lk: Lookups): Transaction[] {
  const q = c.query.trim().toLowerCase();
  const terms = q ? q.split(/\s+/) : [];
  const cats = c.categoryIds.length ? expandCategoryIds(c.categoryIds, lk.categories.values()) : null;
  const accs = c.accountIds.length ? new Set(c.accountIds) : null;
  const tags = c.tagIds.length ? new Set(c.tagIds) : null;
  const curs = c.currencies.length ? new Set(c.currencies) : null;
  const min = c.minAmount ? dec(c.minAmount) : null;
  const max = c.maxAmount ? dec(c.maxAmount) : null;

  return txs.filter((t) => {
    if (t.deletedAt) return false;
    if (c.kind !== "all" && !KIND_GROUPS[c.kind].has(t.kind)) return false;
    if (cats && !txCategoryIds(t).some((id) => cats.has(id))) return false;
    if (accs && !txAccountIds(t).some((id) => accs.has(id))) return false;
    if (tags && !t.tagIds.some((id) => tags.has(id))) return false;
    if (curs && !t.entries.some((e) => curs.has(e.currency))) return false;
    if (min || max) {
      const amt = displayAmount(t).amount;
      if (min && amt.lt(min)) return false;
      if (max && amt.gt(max)) return false;
    }
    if (terms.length) {
      const hay = searchText(t, lk);
      if (!terms.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

export function sortTransactions(txs: Transaction[], key: SortKey): Transaction[] {
  const byDateDesc = (a: Transaction, b: Transaction) =>
    b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt);
  const list = [...txs];
  switch (key) {
    case "date_desc":
      return list.sort(byDateDesc);
    case "date_asc":
      return list.sort((a, b) => -byDateDesc(a, b));
    case "created_desc":
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    case "amount_desc":
    case "amount_asc": {
      const amt = new Map(list.map((t) => [t.id, displayAmount(t).amount]));
      const dir = key === "amount_desc" ? -1 : 1;
      return list.sort((a, b) => dir * amt.get(a.id)!.cmp(amt.get(b.id)!) || byDateDesc(a, b));
    }
  }
}

/** 每個分類被多少筆有效交易使用 */
export function categoryUsage(txs: Transaction[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of txs) {
    if (t.deletedAt) continue;
    for (const id of txCategoryIds(t)) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}

/** 每個標籤被多少筆有效交易使用 */
export function tagUsage(txs: Transaction[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of txs) {
    if (t.deletedAt) continue;
    for (const id of new Set(t.tagIds)) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}

/** 每個帳戶被多少筆有效交易使用 */
export function accountUsage(txs: Transaction[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of txs) {
    if (t.deletedAt) continue;
    for (const id of txAccountIds(t)) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}
