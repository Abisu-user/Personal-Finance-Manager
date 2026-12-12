"use client";

import { useRouter } from "next/navigation";
import { SignInForm } from "@/components/auth/sign-in-form";
import { setGuestMode } from "@/lib/auth/guest-mode";

/** 未登入時的第一個畫面：登入後進入首頁 */
export function LoginScreen() {
  const router = useRouter();
  return (
    <div className="pt-safe pb-safe flex min-h-dvh items-start justify-center overflow-y-auto bg-bg px-4 md:items-center">
      <div className="w-full max-w-sm py-10">
        <div className="mb-6 flex flex-col items-center text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon-192.png" alt="" width={56} height={56} className="rounded-2xl" />
          <h1 className="mt-3 text-xl font-semibold tracking-tight">Personal Finance</h1>
          <p className="mt-1 text-sm text-muted">個人記帳與資產管理</p>
        </div>
        <div className="rounded-2xl bg-surface p-5">
          <SignInForm onSignedIn={() => router.replace("/")} />
        </div>
        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={() => {
              setGuestMode(true);
              router.replace("/");
            }}
            className="text-sm text-muted underline underline-offset-4"
          >
            暫不登入，只在這台裝置使用
          </button>
          <p className="mt-1.5 text-xs text-muted">資料只存在這台裝置，之後可在「更多 → 帳號」登入並匯入。</p>
        </div>
      </div>
    </div>
  );
}
