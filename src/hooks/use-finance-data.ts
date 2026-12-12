"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useMemo } from "react";
import { useApp } from "@/components/providers/app-provider";
import { computeAccountBalances } from "@/lib/finance/ledger";
import { summarizePortfolio } from "@/lib/finance/investments";
import type { Account, Category, InstallmentPlan, InvestmentAsset, InvestmentTrade, RecurringRule, Tag } from "@/lib/domain/types";

export function useAccounts(): Account[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.accounts.orderBy("sortOrder").toArray()).filter((a) => !a.deletedAt),
    [db],
  );
}

export function useCategories(): Category[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.categories.orderBy("sortOrder").toArray()).filter((c) => !c.deletedAt),
    [db],
  );
}

export function useCategoryMap() {
  const cats = useCategories();
  return useMemo(() => new Map((cats ?? []).map((c) => [c.id, c])), [cats]);
}

export function useTags(): Tag[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.tags.toArray()).filter((t) => !t.deletedAt).sort((a, b) => a.name.localeCompare(b.name, "zh-Hant")),
    [db],
  );
}

export function useTagMap() {
  const tags = useTags();
  return useMemo(() => new Map((tags ?? []).map((t) => [t.id, t])), [tags]);
}

/** 全部有效交易（使用統計、刪除保護提示用） */
export function useAllTransactions() {
  const { db } = useApp();
  return useLiveQuery(async () => (await db.transactions.toArray()).filter((t) => !t.deletedAt), [db]);
}

/**
 * 帳戶餘額：讀取全部交易重新計算。
 * 實測 5 萬筆交易計算約 40ms（見 docs/PROGRESS.md），個人使用量下不需要快照。
 */
export function useBalances() {
  const { db } = useApp();
  return useLiveQuery(async () => {
    const [accounts, txs] = await Promise.all([db.accounts.toArray(), db.transactions.toArray()]);
    return computeAccountBalances(accounts, txs);
  }, [db]);
}

export function useTransactionsInRange(from: string, to: string) {
  const { db } = useApp();
  return useLiveQuery(
    async () =>
      (await db.transactions.where("occurredDate").between(from, to, true, true).toArray())
        .filter((t) => !t.deletedAt)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt)),
    [db, from, to],
  );
}

export function usePendingSyncCount() {
  const { db } = useApp();
  return useLiveQuery(() => db.syncQueue.where("status").equals("pending").count(), [db]);
}

export function useRecurringRules(): RecurringRule[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.recurringRules.toArray()).filter((r) => !r.deletedAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [db],
  );
}

export function useInstallmentPlans(): InstallmentPlan[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.installmentPlans.toArray()).filter((p) => !p.deletedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [db],
  );
}

export function useInvestmentAssets(): InvestmentAsset[] | undefined {
  const { db } = useApp();
  return useLiveQuery(
    async () => (await db.investmentAssets.toArray()).filter((a) => !a.deletedAt).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    [db],
  );
}

export function useInvestmentTrades(): InvestmentTrade[] | undefined {
  const { db } = useApp();
  return useLiveQuery(async () => (await db.investmentTrades.toArray()).filter((t) => !t.deletedAt), [db]);
}

/** 投資組合總覽（持股、市值、損益）；本機重算，不呼叫外部服務 */
export function usePortfolio() {
  const { db } = useApp();
  return useLiveQuery(async () => {
    const [assets, trades, quotes] = await Promise.all([db.investmentAssets.toArray(), db.investmentTrades.toArray(), db.priceQuotes.toArray()]);
    return summarizePortfolio(assets, trades, quotes);
  }, [db]);
}

/** 走勢圖需要的全部資料（本機） */
export function useHistoryInputs() {
  const { db } = useApp();
  return useLiveQuery(async () => {
    const [accounts, txs, assets, trades, quotes] = await Promise.all([
      db.accounts.toArray(),
      db.transactions.toArray(),
      db.investmentAssets.toArray(),
      db.investmentTrades.toArray(),
      db.priceQuotes.toArray(),
    ]);
    return { accounts, txs, assets, trades, quotes };
  }, [db]);
}
