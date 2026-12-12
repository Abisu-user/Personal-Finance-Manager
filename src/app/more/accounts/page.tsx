"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { CategoryIcon } from "@/components/ui/category-icon";
import { Money } from "@/components/ui/money";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useBalances } from "@/hooks/use-finance-data";
import { createAccount, updateAccount } from "@/lib/db/repository";
import type { Account, AccountType } from "@/lib/domain/types";
import { isLiability } from "@/lib/finance/ledger";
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
  const [open, setOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new") !== "1") return;
    const t = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(t);
  }, []);

  const list = (accounts ?? []).filter((a) => showArchived || !a.isArchived);

  return (
    <div>
      <PageHeader
        title="帳戶管理"
        action={
          <button onClick={() => setOpen(true)} className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white">
            <Plus size={16} />
            新增
          </button>
        }
      />
      {accounts && list.length === 0 && (
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">還沒有帳戶。</p>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {list.map((a) => {
          const bal = balances?.get(a.id) ?? ZERO;
          return (
            <li key={a.id} className={`flex items-center gap-3 px-4 py-3 ${a.isArchived ? "opacity-50" : ""}`}>
              <CategoryIcon name={a.icon} color={a.color} size={34} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{a.name}</div>
                <div className="text-xs text-muted">
                  {typeLabel(a.type)}
                  {a.currency !== "TWD" && `・${a.currency}`}
                  {a.isArchived && "・已封存"}
                </div>
              </div>
              <div className="text-right">
                <Money value={isLiability(a) ? bal.neg() : bal} currency={a.currency} className="block text-sm" />
                <button
                  className="text-xs text-muted underline-offset-2 hover:underline"
                  onClick={async () => {
                    await updateAccount(db, a.id, { isArchived: !a.isArchived });
                    toast({ message: a.isArchived ? "已取消封存" : "已封存，歷史交易仍保留" });
                  }}
                >
                  {a.isArchived ? "取消封存" : "封存"}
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
        帳戶已有交易時只能封存不能刪除，避免交易失去帳戶。餘額調整功能將於 Phase 4 加入，並會留下調整紀錄。
      </p>

      <NewAccountSheet open={open} onClose={() => setOpen(false)} nextOrder={accounts?.length ?? 0} />
    </div>
  );
}

function NewAccountSheet({ open, onClose, nextOrder }: { open: boolean; onClose: () => void; nextOrder: number }) {
  const { db } = useApp();
  const toast = useToast();
  const [type, setType] = useState<AccountType>("cash");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("TWD");
  const [opening, setOpening] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const meta = TYPES.find((t) => t.type === type)!;
  const liability = type === "credit_card" || type === "other_liability";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const nm = name.trim() || meta.label;
    const ob = opening.trim() || "0";
    if (!isValidDecimal(ob)) return setError("初始金額格式錯誤");
    setBusy(true);
    try {
      const acc: Omit<Account, "id" | "createdAt" | "updatedAt" | "revision" | "syncedRevision" | "deletedAt"> = {
        name: nm,
        type,
        currency,
        openingBalance: ob,
        openingDate: localDate(),
        icon: meta.icon,
        color: meta.color,
        note: "",
        sortOrder: nextOrder,
        includeInNetWorth: true,
        isActive: true,
        isArchived: false,
        hiddenOnDashboard: false,
      };
      await createAccount(db, acc);
      toast({ message: `已建立「${nm}」` });
      setName("");
      setOpening("");
      setError(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "建立失敗");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="新增帳戶">
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {TYPES.map((t) => (
            <button
              type="button"
              key={t.type}
              onClick={() => {
                setType(t.type);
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
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`名稱（例如：${type === "bank" ? "台新 Richart" : meta.label}）`}
          maxLength={40}
          className="h-11 w-full rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
        />
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="h-11 rounded-xl bg-surface-2 px-3 text-sm" aria-label="幣別">
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <input
            inputMode="decimal"
            value={opening}
            onChange={(e) => setOpening(e.target.value.replace(/[^\d.-]/g, ""))}
            placeholder={liability ? "目前欠款金額" : "目前餘額"}
            className="num h-11 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
          />
        </div>
        {liability && <p className="text-xs text-muted">信用卡等負債帳戶請輸入目前欠款（正數），會計入總負債而不是資產。</p>}
        {error && <p className="text-sm text-danger">{error}</p>}
        <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
          建立帳戶
        </button>
      </form>
    </Sheet>
  );
}
