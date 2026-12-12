"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { useToast } from "@/components/ui/toast";
import { authErrorMessage } from "@/lib/supabase/errors";

/** 變更密碼；也是「忘記密碼」信件連結登入後的落地頁 */
export default function PasswordPage() {
  const { cloud, userId } = useApp();
  const router = useRouter();
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!cloud || busy) return;
    if (pw.length < 8) return setErr("密碼至少 8 個字元");
    if (pw !== pw2) return setErr("兩次輸入的密碼不一致");
    setBusy(true);
    setErr(null);
    const { error } = await cloud.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setErr(authErrorMessage(error));
    toast({ message: "密碼已更新" });
    router.replace("/more/account");
  }

  return (
    <div>
      <PageHeader title="設定密碼" />
      {!userId ? (
        <p className="rounded-2xl bg-surface p-4 text-sm text-muted">
          請先<Link href="/more/account" className="text-accent">登入</Link>。若是從重設密碼信開啟，連結可能已過期，請重新申請。
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3 rounded-2xl bg-surface p-4">
          <label className="block text-sm">
            <div className="mb-1.5">新密碼</div>
            <input className="h-11 w-full min-w-0 rounded-xl bg-surface-2 px-3" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
          </label>
          <label className="block text-sm">
            <div className="mb-1.5">再次輸入新密碼</div>
            <input className="h-11 w-full min-w-0 rounded-xl bg-surface-2 px-3" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
          </label>
          {err && <p className="text-sm text-danger">{err}</p>}
          <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "處理中…" : "更新密碼"}
          </button>
        </form>
      )}
    </div>
  );
}
