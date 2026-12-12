"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { AppearancePicker } from "@/components/ui/appearance-picker";
import { CategoryIcon } from "@/components/ui/category-icon";
import { Money } from "@/components/ui/money";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useAllTransactions, useBalances } from "@/hooks/use-finance-data";
import { createAccount, deleteAccount, reorderAccounts, updateAccount, type AccountInput } from "@/lib/db/repository";
import type { Account, AccountType } from "@/lib/domain/types";
import { isLiability } from "@/lib/finance/ledger";
import { accountUsage } from "@/lib/finance/query";
import { ZERO, isValidDecimal } from "@/lib/money/decimal";
import { localDate } from "@/lib/utils/time";

const TYPES: { type: AccountType; label: string; icon: string; color: string }[] = [
  { type: "cash", label: "現金", icon: "wallet", color: "#0f7a68" },
  { type: "bank", label: "銀行帳戶", icon: "landmark", color: "#2f5bd3" },
  { type: "credit_card", label: "信用卡", icon: "credit-card", color: "#b4476b" },
  { type: "e_wallet", label: "電子支付", icon: "smartphone", color: "#0ea5e9" },
  { type: "stored_value", label: "儲值卡", icon: "wallet-cards", color: "#d97706" },
  { type: "brokerage", label: "證券交割帳戶", icon: "line-chart", color: "#7c3aed" },
  { type: "foreign_currency", label: "外幣帳戶", icon: "coins", color: "#0891b2" },
  { type: "other_asset", label: "其他資產", icon: "circle-ellipsis", color: "#64748b" },
  { type: "other_liability", label: "其他負債", icon: "receipt", color: "#78716c" },
];
const CURRENCIES = ["TWD", "USD", "JPY", "EUR", "GBP", "HKD"];
const typeLabel = (t: AccountType) => TYPES.find((x) => x.type === t)?.label ?? t;

export default function AccountsPage() {
  const { db } = useApp();
  const toast = useToast();
  const accounts = useAccounts();
  const balances = useBalances();
  const txs = useAllTransactions();
  const usage = useMemo(() => accountUsage(txs ?? []), [txs]);
  const [editing, setEditing] = useState<Account | "new" | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new") !== "1") return;
    const t = setTimeout(() => setEditing("new"), 0);
    return () => clearTimeout(t);
  }, []);

  const ordered = useMemo(() => [...(accounts ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [accounts]);
  const list = ordered.filter((a) => showArchived || !a.isArchived);

  async function move(i: number, delta: number) {
    const j = i + delta;
    if (j < 0 || j >= list.length) return;
    // 在完整清單中交換兩個帳戶的位置（已封存但未顯示的帳戶位置不變）
    const ids = ordered.map((a) => a.id);
    const ai = ids.indexOf(list[i].id);
    const bi = ids.indexOf(list[j].id);
    [ids[ai], ids[bi]] = [ids[bi], ids[ai]];
    try {
      await reorderAccounts(db, ids);
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "排序失敗", tone: "error" });
    }
  }

  return (
    <div>
      <PageHeader
        title="帳戶管理"
        action={
          <button onClick={() => setEditing("new")} className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white">
            <Plus size={16} />
            新增
          </button>
        }
      />
      {accounts && list.length === 0 && (
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">還沒有帳戶。</p>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {list.map((a, i) => {
          const bal = balances?.get(a.id) ?? ZERO;
          return (
            <li key={a.id} className={`flex items-center gap-2 py-2.5 pr-2 pl-4 ${a.isArchived || !a.isActive ? "opacity-60" : ""}`}>
              <button onClick={() => setEditing(a)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <CategoryIcon name={a.icon} color={a.color} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{a.name}</div>
                  <div className="truncate text-xs text-muted">
                    {typeLabel(a.type)}
                    {a.currency !== "TWD" && `・${a.currency}`}
                    {a.isArchived && "・已封存"}
                    {!a.isActive && !a.isArchived && "・停用"}
                    {!a.includeInNetWorth && "・不計入淨資產"}
                  </div>
                </div>
                <Money value={isLiability(a) ? bal.neg() : bal} currency={a.currency} className="shrink-0 text-sm" />
              </button>
              <div className="flex shrink-0 flex-col">
                <button onClick={() => void move(i, -1)} disabled={i === 0} className="rounded-full p-1 text-muted disabled:opacity-25" aria-label={`${a.name} 上移`}>
                  <ArrowUp size={15} />
                </button>
                <button onClick={() => void move(i, 1)} disabled={i === list.length - 1} className="rounded-full p-1 text-muted disabled:opacity-25" aria-label={`${a.name} 下移`}>
                  <ArrowDown size={15} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {accounts?.some((a) => a.isArchived) && (
        <button onClick={() => setShowArchived((x) => !x)} className="mt-3 px-1 text-sm text-muted">
          {showArchived ? "隱藏已封存帳戶" : "顯示已封存帳戶"}
        </button>
      )}
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        點帳戶可以修改名稱、圖示、初始餘額等設定。已有交易的帳戶只能封存不能刪除，避免交易失去帳戶。餘額調整（留下調整紀錄）將於 Phase 4 加入。
      </p>

      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "新增帳戶" : "編輯帳戶"}>
        {editing && (
          <AccountEditor
            key={editing === "new" ? "new" : editing.id}
            account={editing === "new" ? undefined : editing}
            used={editing === "new" ? 0 : (usage.get(editing.id) ?? 0)}
            nextOrder={ordered.reduce((m, a) => Math.max(m, a.sortOrder + 1), 0)}
            onDone={() => setEditing(null)}
          />
        )}
      </Sheet>
    </div>
  );
}

function AccountEditor({
  account,
  used,
  nextOrder,
  onDone,
}: {
  account?: Account;
  used: number;
  nextOrder: number;
  onDone: () => void;
}) {
  const { db } = useApp();
  const toast = useToast();
  const [type, setType] = useState<AccountType>(account?.type ?? "cash");
  const meta = TYPES.find((t) => t.type === type)!;
  const [name, setName] = useState(account?.name ?? "");
  const [currency, setCurrency] = useState(account?.currency ?? "TWD");
  const [opening, setOpening] = useState(account?.openingBalance ?? "");
  const [openingDate, setOpeningDate] = useState(account?.openingDate ?? localDate());
  const [icon, setIcon] = useState(account?.icon ?? meta.icon);
  const [color, setColor] = useState(account?.color ?? meta.color);
  const [note, setNote] = useState(account?.note ?? "");
  const [includeInNetWorth, setInclude] = useState(account?.includeInNetWorth ?? true);
  const [isActive, setActive] = useState(account?.isActive ?? true);
  const [hiddenOnDashboard, setHidden] = useState(account?.hiddenOnDashboard ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const liability = type === "credit_card" || type === "other_liability";

  async function run(fn: () => Promise<unknown>, ok: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast({ message: ok });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const nm = name.trim() || meta.label;
    const ob = String(opening).trim() || "0";
    if (!isValidDecimal(ob)) return setError("初始金額格式錯誤");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) return setError("請選擇初始餘額日期");
    const common = { name: nm, openingBalance: ob, openingDate, icon, color, note: note.trim(), includeInNetWorth, isActive, hiddenOnDashboard };
    if (account) {
      void run(() => updateAccount(db, account.id, common), "已儲存帳戶");
    } else {
      const input: AccountInput = { ...common, type, currency, sortOrder: nextOrder, isArchived: false };
      void run(() => createAccount(db, input), `已建立「${nm}」`);
    }
  }

  return (
    <>
      <form onSubmit={submit} className="space-y-3">
        {account ? (
          <p className="text-xs text-muted">
            類型：{typeLabel(account.type)}・幣別：{account.currency}（建立後不能修改，避免歷史交易換算錯誤）
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {TYPES.map((t) => (
              <button
                type="button"
                key={t.type}
                onClick={() => {
                  setType(t.type);
                  setIcon(t.icon);
                  setColor(t.color);
                  if (t.type === "foreign_currency" && currency === "TWD") setCurrency("USD");
                }}
                className={`flex flex-col items-center gap-1 rounded-xl py-2.5 text-xs ${
                  type === t.type ? "bg-surface-2 font-semibold ring-2 ring-accent" : "text-muted"
                }`}
              >
                <CategoryIcon name={t.icon} color={t.color} size={30} />
                {t.label}
              </button>
            ))}
          </div>
        )}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`名稱（例如：${type === "bank" ? "台新 Richart" : meta.label}）`}
          maxLength={40}
          className="h-11 w-full rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
          aria-label="帳戶名稱"
        />
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            disabled={!!account}
            className="h-11 rounded-xl bg-surface-2 px-3 text-sm disabled:opacity-60"
            aria-label="幣別"
          >
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <input
            inputMode="decimal"
            value={opening}
            onChange={(e) => setOpening(e.target.value.replace(/[^\d.-]/g, ""))}
            placeholder={liability ? "初始欠款金額" : "初始餘額"}
            className="num h-11 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
            aria-label={liability ? "初始欠款金額" : "初始餘額"}
          />
        </div>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted">初始餘額日期</span>
          <input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} className="min-w-0 rounded-xl bg-surface-2 px-3 text-sm" />
        </label>
        {liability && <p className="text-xs text-muted">信用卡等負債帳戶請輸入欠款（正數），會計入總負債而不是資產。</p>}
        {account && used > 0 && (
          <p className="text-xs text-muted">修改初始餘額會連同 {used} 筆交易一起重新計算目前餘額。若要記錄「對帳差額」，請使用 Phase 4 的餘額調整。</p>
        )}

        <details className="rounded-xl bg-surface-2/50 px-3 py-2 text-sm" open={!!account}>
          <summary className="cursor-pointer text-muted">外觀與其他設定</summary>
          <div className="mt-3 space-y-3">
            <AppearancePicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="備註"
              className="w-full rounded-xl bg-surface-2 px-3 py-2 text-sm outline-none placeholder:text-muted"
            />
            <Toggle label="列入總資產／淨資產" checked={includeInNetWorth} onChange={setInclude} />
            <Toggle label="啟用（停用後不出現在記帳選單）" checked={isActive} onChange={setActive} />
            <Toggle label="在首頁隱藏" checked={hiddenOnDashboard} onChange={setHidden} />
          </div>
        </details>

        {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
          {account ? "儲存" : "建立帳戶"}
        </button>

        {account && (
          <div className="grid grid-cols-2 gap-2 text-sm">
            <button
              type="button"
              onClick={() =>
                void run(
                  () => updateAccount(db, account.id, { isArchived: !account.isArchived }),
                  account.isArchived ? "已取消封存" : "已封存，歷史交易仍保留",
                )
              }
              className="h-10 rounded-xl bg-surface-2"
            >
              {account.isArchived ? "取消封存" : "封存"}
            </button>
            {used === 0 ? (
              <button type="button" onClick={() => setConfirmDel(true)} className="h-10 rounded-xl bg-danger/10 font-medium text-danger">
                刪除
              </button>
            ) : (
              <span className="flex items-center justify-center text-center text-xs text-muted">有 {used} 筆交易，不能刪除</span>
            )}
          </div>
        )}
      </form>
      <ConfirmSheet
        open={confirmDel}
        title={`刪除「${account?.name}」？`}
        message="這個帳戶沒有任何交易，刪除後不再顯示。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDel(false)}
        onConfirm={() => account && void run(() => deleteAccount(db, account.id), "已刪除帳戶")}
      />
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
    </label>
  );
}
