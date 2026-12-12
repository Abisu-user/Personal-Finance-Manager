"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { House, LineChart, ListOrdered, Menu, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useApp } from "@/components/providers/app-provider";
import { NetworkBadge } from "@/components/layout/network-badge";
import { LoginScreen } from "@/components/auth/login-screen";
import { DuePrompt } from "@/components/scheduled/due-prompt";
import { useGuestMode } from "@/lib/auth/guest-mode";

/** 不需要先登入就能開啟的頁面（信件連結的落地頁） */
const PUBLIC_PATHS = ["/auth/callback", "/offline"];

const NAV = [
  { href: "/", label: "首頁", icon: House },
  { href: "/transactions", label: "記帳", icon: ListOrdered },
  { href: "/add", label: "新增", icon: Plus, primary: true },
  { href: "/investments", label: "投資", icon: LineChart },
  { href: "/more", label: "更多", icon: Menu },
] as const;

function isActive(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { error, ready, cloud, userId } = useApp();
  const guest = useGuestMode();

  // 有設定雲端服務、未登入、也沒選擇「暫不登入」→ 先顯示登入畫面
  if (ready && cloud && !userId && !guest && !PUBLIC_PATHS.includes(path)) return <LoginScreen />;

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* 桌面：左側導覽 */}
      <aside className="hidden w-56 shrink-0 flex-col border-r border-line bg-surface px-3 py-5 md:flex">
        <div className="mb-6 px-3 text-[15px] font-semibold tracking-tight">Personal Finance</div>
        <nav className="flex flex-col gap-0.5">
          {NAV.map(({ href, label, icon: Icon, ...rest }) => {
            const active = isActive(path, href);
            const primary = "primary" in rest;
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${
                  primary
                    ? "mt-1 mb-2 bg-accent font-semibold text-white"
                    : active
                      ? "bg-surface-2 font-semibold"
                      : "text-muted hover:bg-surface-2 hover:text-ink"
                }`}
              >
                <Icon size={18} />
                {primary ? "新增記帳" : label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto px-3">
          <NetworkBadge />
        </div>
      </aside>

      {/* 主內容：唯一的滾動區域 */}
      <main
        className="no-scrollbar flex-1 overflow-y-auto overflow-x-hidden"
        style={{ paddingBottom: "calc(var(--nav-h) + env(safe-area-inset-bottom) + 16px)" }}
      >
        <div className="pt-safe mx-auto w-full max-w-3xl px-4 md:px-8 md:pt-6">
          {error && (
            <div className="mt-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
              本機資料庫無法開啟：{error}。請確認瀏覽器未停用網站資料儲存。
            </div>
          )}
          {/* 頁面內容只在用戶端開啟本機資料庫後渲染（本機優先：資料不在伺服器上） */}
          {ready ? children : !error && <div className="h-14" aria-busy="true" />}
          {ready && !PUBLIC_PATHS.includes(path) && <DuePrompt />}
        </div>
      </main>

      {/* 手機：底部固定導覽 */}
      <nav
        className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur md:hidden"
        aria-label="主要導覽"
      >
        <div className="grid h-[var(--nav-h)] grid-cols-5">
          {NAV.map(({ href, label, icon: Icon, ...rest }) => {
            const active = isActive(path, href);
            if ("primary" in rest)
              return (
                <Link key={href} href={href} className="flex items-center justify-center" aria-label="新增記帳">
                  <span
                    className={`flex h-12 w-12 items-center justify-center rounded-full text-white shadow-md ${
                      active ? "bg-ink" : "bg-accent"
                    }`}
                  >
                    <Plus size={24} strokeWidth={2.4} />
                  </span>
                </Link>
              );
            return (
              <Link
                key={href}
                href={href}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] ${
                  active ? "font-semibold text-ink" : "text-muted"
                }`}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={21} strokeWidth={active ? 2.3 : 1.8} />
                {label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <header className="flex h-14 items-center justify-between">
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {action}
    </header>
  );
}
