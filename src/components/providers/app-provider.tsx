"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { getDB, requestPersistentStorage, type FinanceDB } from "@/lib/db/local-db";
import { ensureSeeded } from "@/lib/db/repository";
import type { UserSettings } from "@/lib/domain/types";
import { applyTheme } from "@/lib/utils/theme";

interface AppState {
  db: FinanceDB;
  ready: boolean;
  error: string | null;
  settings: UserSettings | undefined;
  /** null = 純本機模式（未登入） */
  userId: string | null;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  // Phase 3 接上 Supabase Auth 後，userId 會來自登入狀態
  const userId: string | null = null;
  const db = useMemo(() => getDB(userId), [userId]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    ensureSeeded(db)
      .then(() => alive && setReady(true))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    void requestPersistentStorage();
    return () => {
      alive = false;
    };
  }, [db]);

  const settings = useLiveQuery(() => db.settings.get("settings"), [db]);

  useEffect(() => {
    if (!settings) return;
    applyTheme(settings.theme, settings.gainColor);
    if (settings.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = () => applyTheme("system", settings.gainColor);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [settings]);

  return <Ctx.Provider value={{ db, ready, error, settings, userId }}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp 必須在 AppProvider 內使用");
  return v;
}
