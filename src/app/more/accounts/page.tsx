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
import { adjustAccountBalance, createAccount, deleteAccount, reorderAccounts, updateAccount, type AccountInput } from "@/lib/db/repository";
import type { Account, AccountType } from "@/lib/domain/types";
import { isLiability } from "@/lib/finance/ledger";
import { accountUsage } from "@/lib/finance/query";
import { ZERO, dec, isValidDecimal, toStr, type Dec } from "@/lib/money/decimal";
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
        點帳戶可以修改名稱、圖示、初始餘額、信用卡帳單設定，或做「餘額調整」（對帳差額會留下一筆調整紀錄）。已有交易的帳戶只能封存不能刪除，避免交易失去帳戶。
      </p>

      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "新增帳戶" : "編輯帳戶"}>
        {editing && (
          <AccountEditor
            key={editing === "new" ? "new" : editing.id}
            account={editing === "new" ? undefined : editing}
            used={editing === "new" ? 0 : (usage.get(editing.id) ?? 0)}
            balance={editing === "new" ? ZERO : (balances?.get(editing.id) ?? ZERO)}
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
  balance,
  nextOrder,
  onDone,
}: {
  account?: Account;
  used: number;
  balance: Dec;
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
  const [adjusting, setAdjusting] = useState(false);
  const [issuer, setIssuer] = useState(account?.creditCard?.issuer ?? "");
  const [creditLimit, setCreditLimit] = useState(account?.creditCard?.creditLimit ?? "");
  const [statementDay, setStatementDay] = useState(String(account?.creditCard?.statementDay ?? ""));
  const [dueDay, setDueDay] = useState(String(account?.creditCard?.dueDay ?? ""));
  const liability = type === "credit_card" || type === "other_liability";
  const isCard = type === "credit_card";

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
    let creditCard: Account["creditCard"];
    if (isCard) {
      const lim = creditLimit.trim() || "0";
      if (!isValidDecimal(lim) || dec(lim).isNegative()) return setError("信用額度格式錯誤");
      const sd = Number(statementDay || 31);
      const dd = Number(dueDay || 15);
      if (!Number.isInteger(sd) || sd < 1 || sd > 31) return setError("結帳日請輸入 1–31");
      if (!Number.isInteger(dd) || dd < 1 || dd > 31) return setError("繳款截止日請輸入 1–31");
      creditCard = { issuer: issuer.trim(), creditLimit: lim, statementDay: sd, dueDay: dd };
    }
    const common = {
      name: nm, openingBalance: ob, openingDate, icon, color, note: note.trim(), includeInNetWorth, isActive, hiddenOnDashboard,
      ...(isCard ? { creditCard } : {}),
    };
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
        {isCard && (
          <div className="space-y-2 rounded-xl bg-surface-2/50 p-3">
            <div className="text-xs font-medium text-muted">信用卡設定</div>
            <div className="grid grid-cols-2 gap-2">
              <input value={issuer} onChange={(e) => setIssuer(e.target.value)} maxLength={40} placeholder="發卡銀行" aria-label="發卡銀行"
                className="h-11 min-w-0 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted" />
              <input inputMode="decimal" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value.replace(/[^\d.]/g, ""))} placeholder="信用額度" aria-label="信用額度"
                className="num h-11 min-w-0 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted" />
              <input inputMode="numeric" value={statementDay} onChange={(e) => setStatementDay(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="每月結帳日（1–31）" aria-label="結帳日"
                className="num h-11 min-w-0 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted" />
              <input inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="繳款截止日（1–31）" aria-label="繳款截止日"
                className="num h-11 min-w-0 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted" />
            </div>
            <p className="text-xs text-muted">結帳日填 31 代表每月月底。未填時以月底結帳、次月 15 日繳款估算。</p>
          </div>
        )}
        {account && used > 0 && (
          <p className="text-xs text-muted">修改初始餘額會連同 {used} 筆交易一起重新計算目前餘額。若要記錄「對帳差額」，請用下方的「餘額調整」。</p>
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
          <button type="button" onClick={() => setAdjusting(true)} className="h-10 w-full rounded-xl bg-surface-2 text-sm">
            餘額調整（對帳）
          </button>
        )}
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
      {account && (
        <Sheet open={adjusting} onClose={() => setAdjusting(false)} title="餘額調整">
          {adjusting && <AdjustBalance account={account} balance={balance} onDone={() => { setAdjusting(false); onDone(); }} />}
        </Sheet>
      )}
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

/** 依實際餘額產生一筆「餘額調整」交易：只影響帳戶，不計入收支 */
function AdjustBalance({ account, balance, onDone }: { account: Account; balance: Dec; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const liability = isLiability(account);
  // 顯示口徑：負債帳戶以欠款正數表示
  const shown = liability ? balance.neg() : balance;
  const [actual, setActual] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const valid = actual.trim() !== "" && isValidDecimal(actual.trim());
  const target = valid ? dec(actual.trim()) : null;
  const diff = target ? target.minus(shown) : null;

  async function save() {
    if (!target || !diff || busy) return;
    if (diff.isZero()) return setError("金額與目前餘額相同，不需要調整");
    setBusy(true);
    setError(null);
    try {
      // 資產口徑的變動：負債帳戶欠款增加＝資產減少
      await adjustAccountBalance(db, account, toStr(liability ? diff.neg() : diff), note.trim());
      toast({ message: "已調整餘額，並留下調整紀錄" });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "調整失敗");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex justify-between rounded-xl bg-surface-2/50 px-3 py-2.5">
        <span className="text-muted">{liability ? "目前欠款" : "目前餘額"}</span>
        <Money value={shown} currency={account.currency} />
      </div>
      <input
        inputMode="decimal"
        value={actual}
        onChange={(e) => setActual(e.target.value.replace(/[^\d.-]/g, ""))}
        placeholder={liability ? "實際欠款（看帳單或網銀）" : "實際餘額（看存摺或網銀）"}
        aria-label={liability ? "實際欠款" : "實際餘額"}
        className="num h-11 w-full rounded-xl bg-surface-2 px-3 outline-none placeholder:text-muted"
      />
      <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="備註（選填，例如：利息、對帳差額）"
        className="h-11 w-full rounded-xl bg-surface-2 px-3 outline-none placeholder:text-muted" />
      {diff && !diff.isZero() && (
        <p className="text-xs text-muted">
          將新增一筆調整 <Money value={diff} currency={account.currency} signed />，不計入收入或支出。
        </p>
      )}
      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-danger">{error}</p>}
      <button onClick={() => void save()} disabled={!valid || busy} className="h-11 w-full rounded-xl bg-accent font-semibold text-white disabled:opacity-50">
        確認調整
      </button>
    </div>
  );
}
