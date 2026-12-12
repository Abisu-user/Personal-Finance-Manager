"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { authErrorMessage } from "@/lib/supabase/errors";

/** 註冊確認信與重設密碼信的落地頁：完成登入後導向 next（只允許站內路徑） */
export default function AuthCallbackPage() {
  const { cloud } = useApp();
  const router = useRouter();
  // 信件連結帶回的錯誤（例如連結過期）
  const [err, setErr] = useState<string | null>(() => {
    const url = new URL(location.href);
    return url.searchParams.get("error_description") ?? new URLSearchParams(url.hash.slice(1)).get("error_description");
  });

  useEffect(() => {
    if (!cloud || err) return;
    const url = new URL(location.href);
    const nextRaw = url.searchParams.get("next") ?? "/more/account";
    const next = nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/more/account";
    void (async () => {
      // 用戶端初始化時會自動以網址中的 code 換取 session；沒有成功才手動交換一次
      let { data } = await cloud.auth.getSession();
      const code = url.searchParams.get("code");
      if (!data.session && code) {
        const res = await cloud.auth.exchangeCodeForSession(code);
        if (res.error) return setErr(authErrorMessage(res.error));
        ({ data } = await cloud.auth.getSession());
      }
      if (!data.session) return setErr("連結無效或已過期，請重新申請。");
      router.replace(next);
    })();
    // 只在進入頁面時執行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloud, router]);

  return (
    <div className="py-10 text-center text-sm">
      {err ? (
        <>
          <p className="text-danger">{err}</p>
          <Link href="/more/account" className="mt-3 inline-block text-accent">
            回到帳號頁
          </Link>
        </>
      ) : (
        <p className="text-muted">正在完成登入…</p>
      )}
    </div>
  );
}
