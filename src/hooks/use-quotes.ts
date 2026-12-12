"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { FinanceDB } from "@/lib/db/local-db";
import { ensureHistory, refreshLatestQuotes, type RefreshReport } from "@/lib/market/quotes";

/**
 * 行情更新狀態（整個 App 共用一份）。
 * 自動更新：App 開啟、回到前景、持股變動時檢查；收盤價已是最新就不會連網。
 */
export interface QuoteState {
  running: boolean;
  lastReport: RefreshReport | null;
  lastRunAt: string | null;
  history: { running: boolean; done: number; total: number; failed: number } | null;
}

let state: QuoteState = { running: false, lastReport: null, lastRunAt: null, history: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<QuoteState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

let inflight: Promise<RefreshReport | null> | null = null;
let historyInflight: Promise<void> | null = null;

export function refreshQuotes(db: FinanceDB, force = false): Promise<RefreshReport | null> {
  if (inflight) return inflight;
  if (typeof navigator !== "undefined" && !navigator.onLine) return Promise.resolve(null);
  set({ running: true });
  inflight = refreshLatestQuotes(db, { force })
    .then((r) => {
      // 什麼都不需要更新時保留上一次的結果
      if (r.updated.length || r.failed.length) set({ lastReport: r, lastRunAt: new Date().toISOString() });
      return r;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
      set({ running: false });
    });
  return inflight;
}

/** 補齊走勢圖需要的歷史收盤價（只下載缺少的月份） */
export function loadHistory(db: FinanceDB): Promise<void> {
  if (historyInflight) return historyInflight;
  if (typeof navigator !== "undefined" && !navigator.onLine) return Promise.resolve();
  set({ history: { running: true, done: 0, total: 0, failed: 0 } });
  historyInflight = ensureHistory(db, {
    onProgress: (done, total) => set({ history: { running: true, done, total, failed: 0 } }),
  })
    .then((r) => set({ history: { running: false, done: r.fetched, total: r.fetched + r.failed, failed: r.failed } }))
    .catch(() => set({ history: { running: false, done: 0, total: 0, failed: 1 } }))
    .finally(() => {
      historyInflight = null;
    });
  return historyInflight;
}

export function useQuoteState(): QuoteState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** 於 AppProvider 呼叫：自動更新持有股票的收盤價 */
export function useQuoteAutoRefresh(db: FinanceDB | null) {
  // 持股組成改變（新增股票、買入）時重新檢查
  const signature = useLiveQuery(
    async () => {
      if (!db) return "";
      const [a, t] = await Promise.all([db.investmentAssets.toArray(), db.investmentTrades.count()]);
      return `${a.map((x) => `${x.id}:${x.revision}`).join("|")}#${t}`;
    },
    [db],
    "",
  );
  useEffect(() => {
    if (!db || !signature) return;
    const t = setTimeout(() => void refreshQuotes(db), 1500);
    return () => clearTimeout(t);
  }, [db, signature]);
  useEffect(() => {
    if (!db) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshQuotes(db);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [db]);
}
