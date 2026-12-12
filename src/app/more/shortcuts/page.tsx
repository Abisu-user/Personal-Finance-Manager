"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BookOpen, Copy, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts } from "@/hooks/use-finance-data";
import type { Account } from "@/lib/domain/types";
import {
  SCOPE_LABEL,
  createToken,
  listTokens,
  regenerateToken,
  revokeToken,
  updateToken,
  type ApiToken,
  type Scope,
} from "@/lib/shortcuts/tokens";

const fmt = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso))
    : "從未使用";

export default function ShortcutsPage() {
  const { cloud, userId, settings } = useApp();
  const accounts = useAccounts();
  const toast = useToast();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiToken | "new" | null>(null);
  const [secret, setSecret] = useState<{ name: string; token: string } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "revoke" | "regenerate"; token: ApiToken } | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  const signedIn = Boolean(cloud && userId);
  const syncOn = Boolean(settings?.cloudSyncEnabled);

  const reload = useCallback(async () => {
    if (!cloud || !userId) return;
    try {
      setTokens(await listTokens(cloud));
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "無法讀取 Token");
    }
  }, [cloud, userId]);

  useEffect(() => {
    if (!cloud || !userId) return;
    let alive = true;
    listTokens(cloud)
      .then((t) => {
        if (!alive) return;
        setTokens(t);
        setLoadError(null);
      })
      .catch((e: unknown) => alive && setLoadError(e instanceof Error ? e.message : "無法讀取 Token"));
    return () => {
      alive = false;
    };
  }, [cloud, userId]);

  const active = (tokens ?? []).filter((t) => !t.revoked_at);
  const revoked = (tokens ?? []).filter((t) => t.revoked_at);
  const accountName = (id: string | null) => accounts?.find((a) => a.id === id)?.name ?? (id ? "（已刪除的帳戶）" : "未設定");

  async function doConfirm() {
    if (!confirm || !cloud) return;
    try {
      if (confirm.kind === "revoke") {
        await revokeToken(cloud, confirm.token.id);
        toast({ message: `已撤銷「${confirm.token.name}」` });
      } else {
        const r = await regenerateToken(cloud, confirm.token.id);
        setSecret({ name: confirm.token.name, token: r.token });
      }
      await reload();
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "操作失敗" });
    }
  }

  return (
    <div>
      <PageHeader title="iPhone 捷徑" />

      <section className="rounded-2xl bg-surface p-4 text-sm leading-relaxed">
        <p>
          設定好後，在 iPhone <b>敲背面三下</b>就會跳出記帳：輸入金額 → 選分類 → 輸入名稱，直接記到雲端，打開 App 後會同步到這裡。
        </p>
        <Link href="/more/shortcuts/guide" className="mt-3 flex h-10 items-center justify-center gap-1 rounded-xl bg-accent-soft font-medium text-accent">
          <BookOpen size={16} />
          看設定教學
        </Link>
      </section>

      {!signedIn && (
        <p className="mt-3 rounded-2xl bg-surface p-4 text-sm text-muted">
          捷徑記帳需要登入並開啟雲端同步。目前是純本機模式，可以使用教學中的「離線記帳」捷徑（開啟 App 並預先填好）。
          <Link href="/more/account" className="mt-2 block font-semibold text-accent">
            前往登入
          </Link>
        </p>
      )}
      {signedIn && !syncOn && (
        <p className="mt-3 rounded-2xl bg-surface p-4 text-sm text-muted">
          雲端同步尚未開啟：捷徑記的帳會存在雲端，但要開啟同步後才會出現在 App 裡。
          <Link href="/more/sync" className="mt-2 block font-semibold text-accent">
            前往同步中心
          </Link>
        </p>
      )}

      {signedIn && (
        <>
          <div className="mt-5 mb-2 flex items-center justify-between px-1">
            <h2 className="text-sm font-semibold">API Token</h2>
            <button onClick={() => setEditing("new")} className="flex h-8 items-center gap-1 rounded-full bg-accent px-3 text-xs font-medium text-white">
              <Plus size={14} />
              建立 Token
            </button>
          </div>
          {loadError && (
            <p className="rounded-2xl bg-surface p-4 text-sm text-danger">
              {loadError}
              <button onClick={() => void reload()} className="ml-2 font-semibold text-accent">
                重試
              </button>
            </p>
          )}
          {tokens && active.length === 0 && (
            <p className="rounded-2xl bg-surface px-4 py-8 text-center text-sm text-muted">還沒有 Token。建立一個給 iPhone 捷徑使用。</p>
          )}
          <ul className="space-y-2">
            {active.map((t) => (
              <li key={t.id} className="rounded-2xl bg-surface p-4 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{t.name}</div>
                    <div className="num text-xs text-muted">{t.token_prefix}…</div>
                  </div>
                  <button onClick={() => setEditing(t)} className="h-8 shrink-0 rounded-full bg-surface-2 px-3 text-xs">
                    修改
                  </button>
                </div>
                <dl className="mt-2 grid grid-cols-[5.5rem_1fr] gap-y-1 text-xs">
                  <dt className="text-muted">預設帳戶</dt>
                  <dd>{accountName(t.default_account_id)}</dd>
                  <dt className="text-muted">權限</dt>
                  <dd>{t.scopes.map((s) => SCOPE_LABEL[s] ?? s).join("、")}</dd>
                  <dt className="text-muted">建立時間</dt>
                  <dd className="num">{fmt(t.created_at)}</dd>
                  {t.regenerated_at && (
                    <>
                      <dt className="text-muted">重新產生</dt>
                      <dd className="num">{fmt(t.regenerated_at)}</dd>
                    </>
                  )}
                  <dt className="text-muted">最後使用</dt>
                  <dd className="num">{fmt(t.last_used_at)}</dd>
                </dl>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button onClick={() => setConfirm({ kind: "regenerate", token: t })} className="h-9 rounded-xl bg-surface-2 text-xs font-medium">
                    重新產生
                  </button>
                  <button onClick={() => setConfirm({ kind: "revoke", token: t })} className="h-9 rounded-xl bg-surface-2 text-xs font-medium text-danger">
                    撤銷
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {revoked.length > 0 && (
            <div className="mt-3">
              <button onClick={() => setShowRevoked((v) => !v)} className="px-1 text-xs text-muted">
                {showRevoked ? "隱藏" : "顯示"}已撤銷（{revoked.length}）
              </button>
              {showRevoked && (
                <ul className="mt-2 divide-y divide-line overflow-hidden rounded-2xl bg-surface text-xs">
                  {revoked.map((t) => (
                    <li key={t.id} className="flex justify-between gap-2 px-4 py-3">
                      <span className="min-w-0 truncate">
                        {t.name} <span className="num text-muted">{t.token_prefix}…</span>
                      </span>
                      <span className="num shrink-0 text-muted">撤銷於 {fmt(t.revoked_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="mt-3 px-1 text-xs leading-relaxed text-muted">
            Token 只在建立或重新產生時顯示一次，雲端只保存無法還原的雜湊值。手機遺失或 Token 外流時，請立即撤銷。
          </p>
        </>
      )}

      <TokenSheet
        editing={editing}
        accounts={(accounts ?? []).filter((a) => a.isActive && !a.isArchived)}
        onClose={() => setEditing(null)}
        onCreated={(name, token) => setSecret({ name, token })}
        onSaved={reload}
      />
      <SecretSheet secret={secret} onClose={() => setSecret(null)} />
      <ConfirmSheet
        open={Boolean(confirm)}
        title={confirm?.kind === "revoke" ? "撤銷這個 Token？" : "重新產生 Token？"}
        message={
          confirm?.kind === "revoke"
            ? `「${confirm?.token.name}」撤銷後立即失效，使用它的捷徑會無法記帳，而且無法復原。`
            : `「${confirm?.token.name}」的舊 Token 會立即失效，需要把新的 Token 貼到捷徑裡。設定不變。`
        }
        confirmLabel={confirm?.kind === "revoke" ? "撤銷" : "重新產生"}
        danger={confirm?.kind === "revoke"}
        onConfirm={() => void doConfirm()}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

function TokenSheet({
  editing,
  accounts,
  onClose,
  onCreated,
  onSaved,
}: {
  editing: ApiToken | "new" | null;
  accounts: Account[];
  onClose: () => void;
  onCreated: (name: string, token: string) => void;
  onSaved: () => Promise<void>;
}) {
  return (
    <Sheet open={Boolean(editing)} onClose={onClose} title={editing === "new" ? "建立 Token" : "修改 Token"}>
      {editing && <TokenForm key={editing === "new" ? "new" : editing.id} editing={editing} accounts={accounts} onClose={onClose} onCreated={onCreated} onSaved={onSaved} />}
    </Sheet>
  );
}

function TokenForm({
  editing,
  accounts,
  onClose,
  onCreated,
  onSaved,
}: {
  editing: ApiToken | "new";
  accounts: Account[];
  onClose: () => void;
  onCreated: (name: string, token: string) => void;
  onSaved: () => Promise<void>;
}) {
  const { cloud, settings } = useApp();
  const isNew = editing === "new";
  const cash = accounts.find((a) => a.type === "cash") ?? accounts.find((a) => a.type !== "credit_card") ?? accounts[0];
  const [name, setName] = useState(isNew ? "iPhone 捷徑" : editing.name);
  const [accountId, setAccountId] = useState(isNew ? (cash?.id ?? "") : (editing.default_account_id ?? ""));
  const [scopes, setScopes] = useState<Scope[]>(isNew ? ["transactions:write", "lookup:read"] : editing.scopes);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!cloud || busy) return;
    if (!name.trim()) return setError("請輸入名稱");
    if (scopes.length === 0) return setError("至少要有一項權限");
    if (!accountId) return setError("請選擇預設帳戶");
    setBusy(true);
    setError(null);
    try {
      if (isNew) {
        const r = await createToken(cloud, name, scopes, accountId);
        onCreated(name.trim(), r.token);
      } else {
        await updateToken(cloud, editing.id, name, scopes, accountId);
      }
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "儲存失敗");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Labeled label="名稱（例如：我的 iPhone）">
        <input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} className={fieldClass} aria-label="Token 名稱" />
      </Labeled>
      <Labeled label="預設帳戶（捷徑沒選帳戶時記到這裡）">
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={fieldClass} aria-label="預設帳戶">
          <option value="" disabled>
            選擇帳戶
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Labeled>
      <fieldset>
        <legend className="mb-1 text-xs text-muted">權限範圍</legend>
        {(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => (
          <label key={s} className="flex h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={scopes.includes(s)}
              onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
              className="h-5 w-5 accent-[var(--accent)]"
            />
            {SCOPE_LABEL[s]}
          </label>
        ))}
        <p className="text-xs text-muted">教學中的捷徑兩項都需要（先讀分類清單，再新增記帳）。</p>
      </fieldset>
      {!settings?.cloudSyncEnabled && <p className="text-xs text-muted">提醒：帳戶要先同步到雲端才能設為預設帳戶。</p>}
      {error && <p className="text-sm text-danger">{error}</p>}
      <button onClick={() => void submit()} disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
        {isNew ? "建立" : "儲存"}
      </button>
    </div>
  );
}

function SecretSheet({ secret, onClose }: { secret: { name: string; token: string } | null; onClose: () => void }) {
  const toast = useToast();
  return (
    <Sheet open={Boolean(secret)} onClose={onClose} title="複製你的 Token">
      {secret && (
        <div className="space-y-3 text-sm">
          <p className="text-muted">
            「{secret.name}」的 Token <b className="text-ink">只會顯示這一次</b>。請現在複製，貼到捷徑的 Authorization 標頭（教學第 3 步）。
          </p>
          <code className="num block break-all rounded-xl bg-surface-2 p-3 text-xs" aria-label="Token">
            {secret.token}
          </code>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(secret.token);
                toast({ message: "已複製 Token" });
              } catch {
                toast({ message: "無法自動複製，請長按上方文字複製" });
              }
            }}
            className="flex h-11 w-full items-center justify-center gap-1 rounded-xl bg-accent font-semibold text-white"
          >
            <Copy size={16} />
            複製 Token
          </button>
          <p className="text-xs text-muted">不要把 Token 分享給別人；有 Token 就能在你的帳本新增記帳。</p>
          <button onClick={onClose} className="h-11 w-full rounded-xl bg-surface-2 font-medium">
            我已經複製好了
          </button>
        </div>
      )}
    </Sheet>
  );
}
