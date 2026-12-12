"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { backupReminderDue, REMIND_DAYS, snoozeBackupReminder } from "@/lib/data/backup";

/** 首頁：純本機模式超過 30 天沒有備份時提醒（開啟雲端同步時不顯示） */
export function BackupReminder() {
  const { db, settings } = useApp();
  const [due, setDue] = useState(false);
  const syncOn = Boolean(settings?.cloudSyncEnabled);

  useEffect(() => {
    let alive = true;
    void backupReminderDue(db).then((v) => alive && setDue(v));
    return () => {
      alive = false;
    };
  }, [db, syncOn]);

  if (!due || syncOn) return null;
  return (
    <section aria-label="備份提醒" className="mt-5 rounded-2xl bg-surface p-4 text-sm">
      <div className="flex items-start gap-3">
        <ShieldAlert size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-medium">已超過 {REMIND_DAYS} 天沒有備份</div>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            資料只存在這台裝置的瀏覽器中，清除網站資料、換手機或系統清理空間都可能讓資料消失。
          </p>
          <div className="mt-3 flex gap-2">
            <Link href="/more/data" className="rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-white">
              立即備份
            </Link>
            <button
              type="button"
              onClick={async () => {
                await snoozeBackupReminder(db, 7);
                setDue(false);
              }}
              className="rounded-xl bg-surface-2 px-3 py-2 text-xs font-medium"
            >
              7 天後再提醒
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
