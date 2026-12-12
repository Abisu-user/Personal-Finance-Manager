"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useQuoteAutoRefresh } from "@/hooks/use-quotes";
import { getDB, requestPersistentStorage, type FinanceDB } from "@/lib/db/local-db";
import { ensureSeeded } from "@/lib/db/repository";
import { generateDueTransactions } from "@/lib/db/scheduled";
import type { UserSettings } from "@/lib/domain/types";
import { applyTheme } from "@/lib/utils/theme";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { LAST_SYNC_KEY, runSync, type SyncReport } from "@/lib/sync/engine";
import { supabaseTransport } from "@/lib/sync/supabase-transport";

export type SyncStatus = "off" | "idle" | "syncing" | "offline" | "error";

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: string | null;
  lastError: string | null;
  lastReport: SyncReport | null;
  /** 立即同步（手動）。未登入或未開啟同步時不做任何事 */
  syncNow: () => Promise<SyncReport | null>;
}

interface AppState {
  db: FinanceDB;
  ready: boolean;
  error: string | null;
  settings: UserSettings | undefined;
  /** null = 純本機模式（未登入） */
  userId: string | null;
  email: string | null;
  /** 未設定 Supabase 環境變數時為 null */
  cloud: SupabaseClient | null;
  sync: SyncState;
}

const Ctx = createContext<AppState | null>(null);

const SYNC_INTERVAL = 5 * 60_000;
const SYNC_DEBOUNCE = 2_000;

export function AppProvider({ children }: { children: ReactNode }) {
  const cloud = useMemo(() => getSupabaseBrowser(), []);
  const [auth, setAuth] = useState<{ ready: boolean; userId: string | null; email: string | null }>({
    ready: !cloud,
    userId: null,
    email: null,
  });

  // 登入狀態：本機讀取 session（離線也可），之後監聽變化
  useEffect(() => {
    if (!cloud) return;
    let alive = true;
    void cloud.auth.getSession().then(({ data }) => {
      if (!alive) return;
      const u = data.session?.user;
      setAuth({ ready: true, userId: u?.id ?? null, email: u?.email ?? null });
    });
    const { data } = cloud.auth.onAuthStateChange((_event, session) => {
      const u = session?.user;
      setAuth((prev) =>
        prev.ready && prev.userId === (u?.id ?? null) && prev.email === (u?.email ?? null)
          ? prev
          : { ready: true, userId: u?.id ?? null, email: u?.email ?? null },
      );
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, [cloud]);

  const userId = auth.ready ? auth.userId : null;
  // 每個使用者獨立資料庫；切換帳號時不會讀到上一個帳號的資料
  const db = useMemo(() => (auth.ready ? getDB(userId) : null), [auth.ready, userId]);
  const [seeded, setSeeded] = useState<FinanceDB | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!db) return;
    let alive = true;
    ensureSeeded(db)
      .then(() => alive && setSeeded(db))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    void requestPersistentStorage();
    return () => {
      alive = false;
    };
  }, [db]);

  const settings = useLiveQuery(() => db?.settings.get("settings"), [db]);

  useEffect(() => {
    if (!settings) return;
    applyTheme(settings.theme, settings.gainColor);
    if (settings.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = () => applyTheme("system", settings.gainColor);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [settings]);

  const ready = Boolean(db && seeded === db);
  const sync = useSyncController(ready ? db : null, cloud, userId, settings?.cloudSyncEnabled ?? false);
  useScheduledGeneration(ready ? db : null);
  useQuoteAutoRefresh(ready ? db : null);

  // 尚未知道登入狀態前先用訪客資料庫物件佔位（ready = false，頁面不會渲染）
  const value: AppState = {
    db: db ?? getDB(null),
    ready,
    error,
    settings,
    userId,
    email: auth.email,
    cloud,
    sync,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * 同步排程：App 開啟、回到前景、恢復網路、資料變更後 2 秒、每 5 分鐘、手動。
 * 只有「已登入且已開啟雲端同步」時才會送出資料。
 */
function useSyncController(
  db: FinanceDB | null,
  cloud: SupabaseClient | null,
  userId: string | null,
  enabled: boolean,
): SyncState {
  const active = Boolean(db && cloud && userId && enabled);
  const [status, setStatus] = useState<SyncStatus>("off");
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastReport, setLastReport] = useState<SyncReport | null>(null);
  const running = useRef<Promise<SyncReport | null> | null>(null);
  const again = useRef(false);

  const lastSyncAt = useLiveQuery(
    async () => ((await db?.meta.get(LAST_SYNC_KEY))?.value as string | undefined) ?? null,
    [db],
  );

  const syncNow = useCallback(async (): Promise<SyncReport | null> => {
    if (!active || !db || !cloud) return null;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setStatus("offline");
      return null;
    }
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const job = (async () => {
      setStatus("syncing");
      try {
        let report: SyncReport;
        do {
          again.current = false;
          report = await runSync(db, supabaseTransport(cloud));
        } while (again.current);
        setLastReport(report);
        setLastError(null);
        setStatus("idle");
        return report;
      } catch (e) {
        setLastError(e instanceof Error ? e.message : String(e));
        setStatus(navigator.onLine ? "error" : "offline");
        return null;
      } finally {
        running.current = null;
      }
    })();
    running.current = job;
    return job;
  }, [active, db, cloud]);

  // 開啟、前景、恢復網路、定時
  useEffect(() => {
    if (!active) return;
    const first = window.setTimeout(() => void syncNow(), 0);
    const onVisible = () => document.visibilityState === "visible" && void syncNow();
    const onOnline = () => void syncNow();
    const onOffline = () => setStatus("offline");
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const timer = window.setInterval(() => document.visibilityState === "visible" && void syncNow(), SYNC_INTERVAL);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.clearInterval(timer);
      window.clearTimeout(first);
    };
  }, [active, syncNow]);

  // 資料變更後 2 秒 debounce
  const queueSize = useLiveQuery(() => (db ? db.syncQueue.where("status").equals("pending").count() : 0), [db]);
  useEffect(() => {
    if (!active || !queueSize) return;
    const t = window.setTimeout(() => void syncNow(), SYNC_DEBOUNCE);
    return () => window.clearTimeout(t);
  }, [active, queueSize, syncNow]);

  return { status: active ? status : "off", lastSyncAt: lastSyncAt ?? null, lastError, lastReport, syncNow };
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp 必須在 AppProvider 內使用");
  return v;
}

/**
 * 到期的重複交易與分期自動記帳：開啟時、回到前景時、規則或計畫變更時、每 30 分鐘（跨日）。
 * 只寫入本機；有開同步時再由同步排程上傳。重複執行不會重複記帳。
 */
function useScheduledGeneration(db: FinanceDB | null) {
  const signature = useLiveQuery(
    async () => {
      if (!db) return "";
      const [r, p] = await Promise.all([db.recurringRules.toArray(), db.installmentPlans.toArray()]);
      return [...r, ...p].map((x) => `${x.id}:${x.revision}`).join("|");
    },
    [db],
    "",
  );
  const running = useRef(false);
  const run = useCallback(async () => {
    if (!db || running.current) return;
    running.current = true;
    try {
      const report = await generateDueTransactions(db);
      if (report.errors.length) console.warn("自動記帳略過：", report.errors);
    } catch (e) {
      console.warn("自動記帳失敗", e);
    } finally {
      running.current = false;
    }
  }, [db]);

  useEffect(() => {
    if (!db) return;
    const t = setTimeout(() => void run(), 300);
    return () => clearTimeout(t);
  }, [db, signature, run]);

  useEffect(() => {
    if (!db) return;
    const onVisible = () => document.visibilityState === "visible" && void run();
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => void run(), 30 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [db, run]);
}
