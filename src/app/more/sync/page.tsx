"use client";

import Link from "next/link";
import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp, type SyncStatus } from "@/components/providers/app-provider";
import { ConfirmSheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { updateSettings } from "@/lib/db/repository";
import type { Account, SyncConflict, SyncEntity, SyncableRecord, Transaction } from "@/lib/domain/types";
import { FIRST_SYNC_KEY, pendingRecordCount, resolveConflict } from "@/lib/sync/engine";

const ENTITY_LABEL: Record<SyncEntity, string> = {
  accounts: "帳戶",
  categories: "分類",
  tags: "標籤",
  transactions: "交易",
  investmentAssets: "投資標的",
  investmentTrades: "投資交易",
  recurringRules: "重複交易",
  installmentPlans: "分期付款",
};

const STATUS_LABEL: Record<SyncStatus, string> = {
  off: "未開啟",
  idle: "已同步",
  syncing: "同步中…",
  offline: "離線中，恢復網路後自動同步",
  error: "同步失敗，稍後自動重試",
};

function formatTime(iso: string | null) {
  if (!iso) return "尚未同步";
  return new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Taipei" }).format(new Date(iso));
}

function describe(entity: SyncEntity, r: SyncableRecord): string {
  if (r.deletedAt) return "已刪除";
  if (entity === "transactions") {
    const t = r as Transaction;
    const amount = t.entries.find((e) => e.role === "account")?.amount ?? "";
    return `${t.occurredDate}　${t.title || "（無標題）"}　${amount}`;
  }
  if (entity === "accounts") {
    const a = r as Account;
    return `${a.name}　期初 ${a.openingBalance} ${a.currency}${a.isArchived ? "（封存）" : ""}`;
  }
  return "name" in r ? String((r as { name: unknown }).name) : r.id;
}

export default function SyncCenterPage() {
  const { db, userId, cloud, settings, sync } = useApp();
  const toast = useToast();
  const [confirmEnable, setConfirmEnable] = useState(false);
  const data = useLiveQuery(
    async () => ({
      pending: await pendingRecordCount(db),
      failed: await db.syncQueue.where("status").equals("failed").toArray(),
      conflicts: await db.syncConflicts.orderBy("createdAt").toArray(),
      firstDone: Boolean(await db.meta.get(FIRST_SYNC_KEY)),
    }),
    [db],
  );
  const enabled = settings?.cloudSyncEnabled ?? false;

  async function manual() {
    const r = await sync.syncNow();
    if (r) toast({ message: `同步完成：上傳 ${r.applied} 筆、下載 ${r.received} 筆${r.pendingConflicts ? `，${r.pendingConflicts} 筆衝突待處理` : ""}` });
  }

  async function retryFailed() {
    await db.syncQueue.where("status").equals("failed").modify({ status: "pending", nextAttemptAt: undefined });
    void sync.syncNow();
  }

  if (!cloud || !userId)
    return (
      <div>
        <PageHeader title="同步中心" />
        <p className="rounded-2xl bg-surface p-4 text-sm leading-relaxed text-muted">
          目前是純本機模式，資料只存在這台裝置。
          {cloud ? (
            <>
              請先<Link href="/more/account" className="text-accent">登入</Link>，再開啟雲端同步。
            </>
          ) : (
            "此網站尚未設定雲端服務。"
          )}
        </p>
      </div>
    );

  return (
    <div className="space-y-5">
      <PageHeader title="同步中心" />

      <section className="rounded-2xl bg-surface p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-medium">雲端同步</div>
            <p className="mt-0.5 text-xs text-muted">開啟後，這台裝置的變更會上傳到雲端（HTTPS），並下載其他裝置的變更。</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="雲端同步"
            onClick={() => (enabled ? void updateSettings(db, { cloudSyncEnabled: false }) : setConfirmEnable(true))}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${enabled ? "bg-accent" : "bg-surface-2"}`}
          >
            <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${enabled ? "left-[22px]" : "left-0.5"}`} />
          </button>
        </div>
      </section>

      <section className="space-y-2 rounded-2xl bg-surface p-4 text-sm">
        <Row label="狀態" value={STATUS_LABEL[sync.status]} />
        <Row label="上次同步" value={formatTime(sync.lastSyncAt)} />
        <Row label="待上傳" value={`${data?.pending ?? 0} 筆`} />
        <Row label="待處理衝突" value={`${data?.conflicts.length ?? 0} 筆`} />
        {sync.lastError && <p className="rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">{sync.lastError}</p>}
        <button
          type="button"
          disabled={!enabled || sync.status === "syncing"}
          onClick={() => void manual()}
          className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-white disabled:opacity-40"
        >
          <RefreshCw size={16} className={sync.status === "syncing" ? "animate-spin" : ""} />
          立即同步
        </button>
      </section>

      {!!data?.failed.length && (
        <section className="rounded-2xl bg-surface p-4 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">上傳失敗（{data.failed.length}）</h2>
            <button type="button" onClick={() => void retryFailed()} className="text-accent">
              全部重試
            </button>
          </div>
          <ul className="mt-2 space-y-1.5 text-xs text-muted">
            {data.failed.slice(0, 20).map((f) => (
              <li key={f.seq} className="break-words">
                {ENTITY_LABEL[f.entity]}：{f.lastError}（已嘗試 {f.attempts} 次）
              </li>
            ))}
          </ul>
        </section>
      )}

      {!!data?.conflicts.length && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-semibold">衝突（兩台裝置修改了同一筆資料）</h2>
          <ul className="space-y-3">
            {data.conflicts.map((c) => (
              <ConflictCard key={c.id} conflict={c} />
            ))}
          </ul>
        </section>
      )}

      <ConfirmSheet
        open={confirmEnable}
        title="開啟雲端同步"
        message={
          data?.firstDone
            ? "將上傳這台裝置尚未同步的變更，並下載其他裝置的變更。"
            : "第一次同步會先下載雲端資料，將同名的預設分類合併，再上傳這台裝置的資料。不會刪除任何一邊的資料。"
        }
        confirmLabel="開啟並同步"
        onConfirm={() => void updateSettings(db, { cloudSyncEnabled: true })}
        onClose={() => setConfirmEnable(false)}
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

function ConflictCard({ conflict: c }: { conflict: SyncConflict }) {
  const { db, sync } = useApp();
  const [busy, setBusy] = useState(false);
  async function pick(keep: "local" | "remote") {
    setBusy(true);
    await resolveConflict(db, c.id, keep);
    setBusy(false);
    void sync.syncNow();
  }
  return (
    <li className="rounded-2xl bg-surface p-4 text-sm">
      <div className="text-xs text-muted">{ENTITY_LABEL[c.entity]}</div>
      <div className="mt-2 grid gap-2">
        <div className="rounded-xl bg-surface-2 p-3">
          <div className="text-xs text-muted">這台裝置</div>
          <div className="mt-0.5 break-words">{describe(c.entity, c.local)}</div>
        </div>
        <div className="rounded-xl bg-surface-2 p-3">
          <div className="text-xs text-muted">雲端（其他裝置）</div>
          <div className="mt-0.5 break-words">{describe(c.entity, c.remote)}</div>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" disabled={busy} onClick={() => void pick("local")} className="h-10 rounded-xl bg-surface-2 font-medium">
          保留這台裝置
        </button>
        <button type="button" disabled={busy} onClick={() => void pick("remote")} className="h-10 rounded-xl bg-surface-2 font-medium">
          採用雲端版本
        </button>
      </div>
      <p className="mt-2 text-xs text-muted">未選的版本仍保存在雲端衝突紀錄中。</p>
    </li>
  );
}
