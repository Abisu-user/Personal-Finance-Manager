"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { NetworkBadge } from "@/components/layout/network-badge";
import { usePendingSyncCount } from "@/hooks/use-finance-data";
import { useApp } from "@/components/providers/app-provider";

/** 只列出已能使用的功能；其他功能依開發階段加入（見 docs/PROGRESS.md） */
const GROUPS = [
  {
    title: "帳號與同步",
    items: [
      { href: "/more/account", label: "帳號" },
      { href: "/more/sync", label: "同步中心" },
    ],
  },
  {
    title: "記帳管理",
    items: [
      { href: "/more/accounts", label: "帳戶管理" },
      { href: "/more/cards", label: "信用卡" },
      { href: "/more/recurring", label: "重複交易" },
      { href: "/more/installments", label: "分期付款" },
      { href: "/more/categories", label: "分類管理" },
      { href: "/more/tags", label: "標籤管理" },
    ],
  },
  {
    title: "分析",
    items: [{ href: "/analysis", label: "財務分析與報表" }],
  },
  {
    title: "系統設定",
    items: [
      { href: "/more/data", label: "備份與資料（匯入匯出）" },
      { href: "/more/shortcuts", label: "iPhone 捷徑" },
      { href: "/more/settings", label: "外觀與記帳設定" },
    ],
  },
];

/** 開發中的功能（目前沒有）；有新項目時列在這裡 */
const UPCOMING: string[] = [];

export default function MorePage() {
  const pending = usePendingSyncCount();
  const { email, settings } = useApp();
  const syncing = Boolean(email && settings?.cloudSyncEnabled);
  return (
    <div>
      <PageHeader title="更多" />
      <div className="rounded-2xl bg-surface px-4 py-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 truncate">{email ? email : "純本機模式（未登入）"}</span>
          <NetworkBadge />
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          {syncing
            ? "雲端同步已開啟，資料同時保存在這台裝置與雲端。"
            : "資料只存在這台裝置的瀏覽器中。清除網站資料會一併刪除記帳紀錄，請定期到「備份與資料」下載備份。"}
          {!syncing && pending ? `　已有 ${pending} 筆變更等待開啟雲端同步。` : ""}
        </p>
      </div>

      {GROUPS.map((g) => (
        <section key={g.title} className="mt-5">
          <h2 className="mb-2 px-1 text-sm font-semibold">{g.title}</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
            {g.items.map((i) => (
              <li key={i.href}>
                <Link href={i.href} className="flex items-center justify-between px-4 py-3.5 text-sm hover:bg-surface-2/60">
                  {i.label}
                  <ChevronRight size={16} className="text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {UPCOMING.length > 0 && (
      <section className="mt-5">
        <h2 className="mb-2 px-1 text-sm font-semibold">開發中</h2>
        <ul className="space-y-1.5 rounded-2xl bg-surface px-4 py-3 text-sm text-muted">
          {UPCOMING.map((u) => (
            <li key={u}>{u}</li>
          ))}
        </ul>
      </section>
      )}
      <p className="mt-6 text-center text-xs text-muted">Personal Finance Manager v0.1.0</p>
    </div>
  );
}
