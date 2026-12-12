"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import Dexie from "dexie";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useLiveQuery } from "dexie-react-hooks";
import { pendingRecordCount } from "@/lib/sync/engine";
import { GUEST_IMPORT_KEY, importGuestData, summarizeGuestData, type GuestSummary } from "@/lib/sync/guest-import";
import { authErrorMessage } from "@/lib/supabase/errors";

const input = "h-11 w-full min-w-0 rounded-xl bg-surface-2 px-3 text-sm";
const primary = "h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50";

export default function AccountPage() {
  const { cloud, userId } = useApp();
  return (
    <div>
      <PageHeader title="帳號" />
      {!cloud ? (
        <p className="rounded-2xl bg-surface p-4 text-sm text-muted">
          此網站尚未設定雲端服務（缺少 Supabase 環境變數），目前只能使用純本機模式。
        </p>
      ) : userId ? (
        <SignedIn />
      ) : (
        <SignInForm />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 未登入

function SignInForm() {
  const { cloud } = useApp();
  const toast = useToast();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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
        toast({ message: "已登入" });
      } else if (mode === "signup") {
        if (password.length < 8) throw new Error("密碼至少 8 個字元");
        const { data, error } = await cloud.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: callback("/more/account") },
        });
        if (error) throw error;
        if (!data.session) setMessage("已寄出確認信，請到信箱點擊連結完成註冊後再登入。");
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

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl bg-surface p-4">
      <p className="text-sm leading-relaxed text-muted">
        登入後可在多台裝置同步。登入不會自動上傳資料，需要在同步中心開啟雲端同步。
      </p>
      <label className="block">
        <div className="mb-1.5 text-sm">電子郵件</div>
        <input className={input} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {mode !== "forgot" && (
        <label className="block">
          <div className="mb-1.5 text-sm">密碼</div>
          <input
            className={input}
            type="password"
            required
            minLength={mode === "signup" ? 8 : undefined}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
      )}
      {message && <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm">{message}</p>}
      <button className={primary} disabled={busy}>
        {busy ? "處理中…" : mode === "signin" ? "登入" : mode === "signup" ? "註冊" : "寄送重設密碼信"}
      </button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-accent" onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setMessage(null); }}>
          {mode === "signup" ? "已有帳號？登入" : "建立新帳號"}
        </button>
        {mode !== "forgot" ? (
          <button type="button" className="text-muted" onClick={() => { setMode("forgot"); setMessage(null); }}>
            忘記密碼
          </button>
        ) : (
          <button type="button" className="text-muted" onClick={() => { setMode("signin"); setMessage(null); }}>
            返回登入
          </button>
        )}
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ 已登入

function SignedIn() {
  const { db, cloud, email, settings, sync } = useApp();
  const toast = useToast();
  const [guest, setGuest] = useState<GuestSummary | null>(null);
  const imported = useLiveQuery(async () => Boolean(await db.meta.get(GUEST_IMPORT_KEY)), [db]);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    if (imported !== false) return;
    void summarizeGuestData().then(setGuest);
  }, [imported]);

  async function doImport(skip: boolean) {
    if (skip) await db.meta.put({ key: GUEST_IMPORT_KEY, value: { at: new Date().toISOString(), copied: 0, skipped: true } });
    else {
      const n = await importGuestData(db);
      toast({ message: `已匯入 ${n} 筆資料${settings?.cloudSyncEnabled ? "，將與雲端合併" : ""}` });
      void sync.syncNow();
    }
    setGuest(null);
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl bg-surface p-4 text-sm">
        <div className="text-muted">目前登入</div>
        <div className="mt-0.5 truncate font-medium">{email}</div>
        <p className="mt-2 text-xs text-muted">
          {settings?.cloudSyncEnabled ? "雲端同步：已開啟" : "雲端同步：未開啟，資料只存在這台裝置"}
        </p>
      </section>

      {guest && imported === false && (
        <section className="rounded-2xl border border-accent/40 bg-surface p-4 text-sm">
          <div className="font-medium">這台裝置有未登入時建立的資料</div>
          <p className="mt-1 text-muted">
            {guest.accounts} 個帳戶、{guest.transactions} 筆交易、{guest.tags} 個標籤。要匯入到此帳號嗎？
            同名的預設分類會合併；原本的訪客資料仍會保留在這台裝置。
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void doImport(true)} className="h-10 rounded-xl bg-surface-2 font-medium">
              不匯入
            </button>
            <button type="button" onClick={() => void doImport(false)} className="h-10 rounded-xl bg-accent font-semibold text-white">
              匯入到此帳號
            </button>
          </div>
        </section>
      )}

      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface text-sm">
        {[
          { href: "/more/sync", label: "同步中心" },
          { href: "/more/account/password", label: "變更密碼" },
        ].map((i) => (
          <li key={i.href}>
            <Link href={i.href} className="flex items-center justify-between px-4 py-3.5 hover:bg-surface-2/60">
              {i.label}
              <ChevronRight size={16} className="text-muted" />
            </Link>
          </li>
        ))}
        <li>
          <button type="button" onClick={() => setLogoutOpen(true)} className="w-full px-4 py-3.5 text-left hover:bg-surface-2/60">
            登出
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setDeleteOpen(true)} className="w-full px-4 py-3.5 text-left text-danger hover:bg-surface-2/60">
            刪除帳號
          </button>
        </li>
      </ul>

      <LogoutSheet open={logoutOpen} onClose={() => setLogoutOpen(false)} />
      {cloud && <DeleteAccountSheet open={deleteOpen} onClose={() => setDeleteOpen(false)} />}
    </div>
  );
}

function useUnsynced() {
  const { db } = useApp();
  return useLiveQuery(async () => ({ pending: await pendingRecordCount(db), conflicts: await db.syncConflicts.count() }), [db]);
}

function LogoutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { db, cloud, settings } = useApp();
  const toast = useToast();
  const unsynced = useUnsynced();
  const [removeLocal, setRemoveLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasUnsynced = Boolean(unsynced && (unsynced.pending || unsynced.conflicts));

  async function logout() {
    if (!cloud || busy) return;
    setBusy(true);
    const name = db.name;
    await cloud.auth.signOut({ scope: "local" });
    if (removeLocal) {
      db.close();
      await Dexie.delete(name);
    }
    setBusy(false);
    onClose();
    toast({ message: removeLocal ? "已登出並移除此帳號在這台裝置的資料" : "已登出，此帳號的本機資料仍保留" });
  }

  return (
    <Sheet open={open} onClose={onClose} title="登出">
      {hasUnsynced && (
        <p className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
          還有 {unsynced!.pending} 筆變更尚未同步{unsynced!.conflicts ? `、${unsynced!.conflicts} 筆衝突未處理` : ""}
          {settings?.cloudSyncEnabled ? "。" : "（未開啟雲端同步）。"}移除本機資料會永久遺失這些變更。
        </p>
      )}
      <div className="space-y-2 text-sm">
        <label className="flex items-start gap-3 rounded-xl bg-surface-2 p-3">
          <input type="radio" name="logout" checked={!removeLocal} onChange={() => setRemoveLocal(false)} className="mt-1" />
          <span>
            <span className="font-medium">保留本機資料（建議）</span>
            <span className="block text-muted">下次登入同一帳號可直接使用；其他帳號無法讀取。</span>
          </span>
        </label>
        <label className="flex items-start gap-3 rounded-xl bg-surface-2 p-3">
          <input type="radio" name="logout" checked={removeLocal} onChange={() => setRemoveLocal(true)} className="mt-1" />
          <span>
            <span className="font-medium">移除此帳號在這台裝置的資料</span>
            <span className="block text-muted">適合共用裝置。雲端資料不受影響。</span>
          </span>
        </label>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <button type="button" onClick={onClose} className="h-11 rounded-xl bg-surface-2 text-sm font-medium">
          取消
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void logout()}
          className={`h-11 rounded-xl text-sm font-semibold text-white ${removeLocal ? "bg-danger" : "bg-accent"}`}
        >
          {removeLocal ? "登出並移除" : "登出"}
        </button>
      </div>
    </Sheet>
  );
}

const DELETE_WORD = "刪除帳號";

function DeleteAccountSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { db, cloud } = useApp();
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function remove() {
    if (!cloud || typed !== DELETE_WORD || busy) return;
    setBusy(true);
    setErr(null);
    const { error } = await cloud.rpc("delete_my_account");
    if (error) {
      setErr(authErrorMessage(error));
      setBusy(false);
      return;
    }
    const name = db.name;
    await cloud.auth.signOut({ scope: "local" });
    db.close();
    await Dexie.delete(name);
    setBusy(false);
    onClose();
    toast({ message: "帳號與雲端資料已刪除" });
  }

  return (
    <Sheet open={open} onClose={onClose} title="刪除帳號">
      <p className="text-sm leading-relaxed text-muted">
        將永久刪除此帳號與所有雲端資料（帳戶、交易、投資紀錄），並移除這台裝置上此帳號的本機資料。此動作無法復原。
        其他裝置上的本機資料不會自動刪除。
      </p>
      <label className="mt-4 block text-sm">
        <div className="mb-1.5">請輸入「{DELETE_WORD}」確認</div>
        <input className={input} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
      <div className="mt-5 grid grid-cols-2 gap-2">
        <button type="button" onClick={onClose} className="h-11 rounded-xl bg-surface-2 text-sm font-medium">
          取消
        </button>
        <button
          type="button"
          disabled={typed !== DELETE_WORD || busy}
          onClick={() => void remove()}
          className="h-11 rounded-xl bg-danger text-sm font-semibold text-white disabled:opacity-40"
        >
          永久刪除
        </button>
      </div>
    </Sheet>
  );
}
