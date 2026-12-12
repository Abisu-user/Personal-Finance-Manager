"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useMemo } from "react";
import { useApp } from "@/components/providers/app-provider";
import { computeAccountBalances } from "@/lib/finance/ledger";
import type { Account, Category } from "@/lib/domain/types";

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

/** 帳戶餘額：讀取全部有效交易重新計算（資料量大時於 Phase 2 改為快照＋增量） */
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
