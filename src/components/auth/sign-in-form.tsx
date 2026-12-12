"use client";

import { useState, type FormEvent } from "react";
import { useApp } from "@/components/providers/app-provider";
import { authErrorMessage } from "@/lib/supabase/errors";
import { setGuestMode } from "@/lib/auth/guest-mode";

const input = "h-11 w-full min-w-0 rounded-xl bg-surface-2 px-3 text-sm";

/** 登入／註冊／忘記密碼表單（登入畫面與帳號頁共用） */
export function SignInForm({ onSignedIn }: { onSignedIn?: () => void }) {
  const { cloud } = useApp();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const switchMode = (m: typeof mode) => {
    setMode(m);
    setMessage(null);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!cloud || busy) return;
    setBusy(true);
    setMessage(null);
    const callback = (next: string) => `${location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
    try {
      if (mode === "signin") {
        const { error } = await cloud.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        setGuestMode(false);
        onSignedIn?.();
      } else if (mode === "signup") {
        if (password.length < 8) throw new Error("密碼至少 8 個字元");
        const { data, error } = await cloud.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: callback("/") },
        });
        if (error) throw error;
        if (data.session) {
          setGuestMode(false);
          onSignedIn?.();
        } else if (data.user && data.user.identities?.length === 0) {
          // 信箱已註冊：Supabase 不會寄信，也不會回報錯誤（避免洩漏帳號是否存在），identities 為空
          setMessage("此電子郵件已經註冊過，請直接登入；忘記密碼可按「忘記密碼？」重設。");
          setMode("signin");
        } else {
          setMessage("已寄出確認信，請到信箱點擊連結完成註冊，之後即可登入。");
          setMode("signin");
        }
      } else {
        const { error } = await cloud.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: callback("/more/account/password"),
        });
        if (error) throw error;
        setMessage("若此信箱已註冊，將收到重設密碼的連結。");
      }
    } catch (err) {
      setMessage(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "signin" ? "登入" : mode === "signup" ? "建立帳號" : "重設密碼";

  return (
    <form onSubmit={submit} className="space-y-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {mode === "forgot" && <p className="text-sm text-muted">輸入註冊的電子郵件，我們會寄出重設密碼的連結。</p>}
      <label className="block">
        <div className="mb-1.5 text-sm">電子郵件</div>
        <input className={input} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {mode !== "forgot" && (
        <div>
          <div className="mb-1.5 flex items-center justify-between text-sm">
            <label htmlFor="pfm-password">密碼</label>
            {mode === "signin" && (
              <button type="button" className="text-xs text-accent" onClick={() => switchMode("forgot")}>
                忘記密碼？
              </button>
            )}
          </div>
          <input
            id="pfm-password"
            className={input}
            type="password"
            required
            minLength={mode === "signup" ? 8 : undefined}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {mode === "signup" && <div className="mt-1 text-xs text-muted">至少 8 個字元</div>}
        </div>
      )}
      {message && <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm">{message}</p>}
      <button className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50" disabled={busy}>
        {busy ? "處理中…" : mode === "signin" ? "登入" : mode === "signup" ? "註冊" : "寄送重設密碼信"}
      </button>
      <div className="text-center text-sm">
        {mode === "signin" ? (
          <button type="button" className="text-accent" onClick={() => switchMode("signup")}>
            還沒有帳號？建立新帳號
          </button>
        ) : (
          <button type="button" className="text-accent" onClick={() => switchMode("signin")}>
            {mode === "signup" ? "已有帳號？登入" : "返回登入"}
          </button>
        )}
      </div>
    </form>
  );
}
