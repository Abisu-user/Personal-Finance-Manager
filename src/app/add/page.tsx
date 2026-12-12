"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { CategoryIcon } from "@/components/ui/category-icon";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategories } from "@/hooks/use-finance-data";
import { createTransaction, updateSettings } from "@/lib/db/repository";
import type { CategoryKind } from "@/lib/domain/types";
import { buildExpenseEntries, buildIncomeEntries, buildTransferEntries } from "@/lib/finance/ledger";
import { dec, toStr } from "@/lib/money/decimal";
import { quickEntrySchema } from "@/lib/validation/transaction";
import { localDate, localTime, toOccurredAt } from "@/lib/utils/time";

type Mode = "expense" | "income" | "transfer" | "investment";
const MODES: { key: Mode; label: string }[] = [
  { key: "expense", label: "支出" },
  { key: "income", label: "收入" },
  { key: "transfer", label: "轉帳" },
  { key: "investment", label: "投資交易" },
];

export default function AddPage() {
  const { db, settings } = useApp();
  const router = useRouter();
  const toast = useToast();
  const accounts = (useAccounts() ?? []).filter((a) => a.isActive && !a.isArchived);
  const categories = useCategories();

  const [mode, setMode] = useState<Mode>("expense");
  const [amount, setAmount] = useState("");
  const [catChoice, setCatChoice] = useState<Partial<Record<CategoryKind, string>>>({});
  const [accountChoice, setAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountIn, setAmountIn] = useState("");
  const [fee, setFee] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(() => localDate());
  const [time, setTime] = useState(() => localTime());
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);

  const kind: CategoryKind = mode === "income" ? "income" : "expense";
  const visibleCats = useMemo(
    () => (categories ?? []).filter((c) => c.kind === kind && !c.isHidden && !c.isArchived && !c.parentId),
    [categories, kind],
  );
  const feeCategory = categories?.find((c) => c.systemKey === "fee");

  // 記住上次使用的帳戶與分類（使用者未手動選擇時套用）
  const prefAccount = settings?.defaultAccountId ?? settings?.lastUsedAccountId;
  const accountId =
    accounts.find((a) => a.id === accountChoice)?.id ??
    accounts.find((a) => a.id === prefAccount)?.id ??
    accounts[0]?.id ??
    "";
  const prefCat = catChoice[kind] ?? settings?.lastUsedCategoryId?.[kind];
  const categoryId = visibleCats.find((c) => c.id === prefCat)?.id ?? visibleCats[0]?.id ?? "";
  const setCategoryId = (id: string) => setCatChoice((x) => ({ ...x, [kind]: id }));

  const fromAcc = accounts.find((a) => a.id === accountId);
  const toAcc = accounts.find((a) => a.id === toAccountId);
  const crossCurrency = mode === "transfer" && fromAcc && toAcc && fromAcc.currency !== toAcc.currency;

  function reset() {
    setAmount("");
    setTitle("");
    setNote("");
    setFee("");
    setAmountIn("");
    setError(null);
    setDate(localDate());
    setTime(localTime());
    amountRef.current?.focus();
  }

  async function save(addAnother: boolean) {
    if (saving.current) return; // 防止連點重複記帳
    setError(null);
    const raw =
      mode === "transfer"
        ? {
            kind: "transfer" as const,
            amount,
            fromAccountId: accountId,
            toAccountId,
            amountIn: crossCurrency ? amountIn : undefined,
            fee: fee || undefined,
            date,
            time,
            title,
            note,
          }
        : { kind: mode as "expense" | "income", amount, accountId, categoryId, date, time, title, note };
    const parsed = quickEntrySchema.safeParse(raw);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "資料格式錯誤");
      return;
    }
    const v = parsed.data;
    saving.current = true;
    setBusy(true);
    try {
      const occurredAt = toOccurredAt(v.date, v.time);
      if (v.kind === "transfer") {
        if (!fromAcc || !toAcc) throw new Error("請選擇帳戶");
        if (crossCurrency && !v.amountIn) throw new Error("跨幣別轉帳請輸入轉入金額");
        await createTransaction(db, {
          kind: toAcc.type === "credit_card" ? "card_payment" : "transfer",
          title: v.title || (toAcc.type === "credit_card" ? "信用卡繳款" : "轉帳"),
          occurredAt,
          occurredDate: v.date,
          note: v.note,
          fxRate: crossCurrency && v.amountIn ? toStr(dec(v.amountIn).div(dec(v.amount))) : null,
          entries: buildTransferEntries({
            fromAccountId: fromAcc.id,
            toAccountId: toAcc.id,
            amountOut: v.amount,
            currencyOut: fromAcc.currency,
            amountIn: crossCurrency ? v.amountIn : undefined,
            currencyIn: toAcc.currency,
            fee: v.fee,
            feeCategoryId: feeCategory?.id ?? null,
          }),
        });
      } else {
        const acc = accounts.find((a) => a.id === v.accountId);
        if (!acc) throw new Error("請選擇帳戶");
        if (acc.currency !== (settings?.baseCurrency ?? "TWD"))
          throw new Error("外幣帳戶收支需要匯率，將於 Phase 6 開放；目前請使用主要貨幣帳戶");
        const build = v.kind === "expense" ? buildExpenseEntries : buildIncomeEntries;
        await createTransaction(db, {
          kind: v.kind,
          title: v.title,
          occurredAt,
          occurredDate: v.date,
          note: v.note,
          entries: build({ accountId: acc.id, categoryId: v.categoryId, amount: v.amount, currency: acc.currency }),
        });
        await updateSettings(db, {
          lastUsedAccountId: acc.id,
          lastUsedCategoryId: { ...(settings?.lastUsedCategoryId ?? {}), [v.kind]: v.categoryId },
        });
      }
      toast({ message: "已記帳" });
      if (addAnother) reset();
      else router.push("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "儲存失敗");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (accounts.length === 0 && categories) {
    return (
      <div className="flex min-h-[60dvh] flex-col justify-center text-sm">
        <p className="text-muted">記帳前需要先建立至少一個帳戶。</p>
        <Link href="/more/accounts?new=1" className="mt-3 font-semibold text-accent">
          建立帳戶
        </Link>
      </div>
    );
  }

  return (
    <div className="pt-3">
      <div role="tablist" className="grid grid-cols-4 gap-1 rounded-xl bg-surface p-1">
        {MODES.map((m) => (
          <button
            key={m.key}
            role="tab"
            aria-selected={mode === m.key}
            onClick={() => {
              setMode(m.key);
              setError(null);
            }}
            className={`h-9 rounded-lg text-sm ${mode === m.key ? "bg-ink font-semibold text-bg" : "text-muted"}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {mode === "investment" ? (
        <div className="mt-6 rounded-2xl bg-surface px-4 py-8 text-center text-sm text-muted">
          投資交易（買入、賣出、股息）會在 Phase 5 加入。
          <br />
          目前請先使用支出、收入與轉帳。
        </div>
      ) : (
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          {/* 金額優先 */}
          <label className="block rounded-2xl bg-surface px-4 py-3">
            <span className="text-xs text-muted">
              {mode === "transfer" ? `轉出金額${fromAcc ? `（${fromAcc.currency}）` : ""}` : "金額"}
            </span>
            <input
              ref={amountRef}
              autoFocus
              inputMode="decimal"
              enterKeyHint="done"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
              placeholder="0"
              className={`num mt-1 block w-full bg-transparent text-4xl font-semibold outline-none placeholder:text-line ${
                mode === "income" ? "text-income" : ""
              }`}
              aria-label="金額"
            />
          </label>

          {mode !== "transfer" ? (
            <>
              <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6">
                {visibleCats.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setCategoryId(c.id)}
                    className={`flex flex-col items-center gap-1 rounded-xl py-2 text-xs ${
                      categoryId === c.id ? "bg-surface font-semibold ring-2 ring-accent" : "text-muted"
                    }`}
                    aria-pressed={categoryId === c.id}
                  >
                    <CategoryIcon name={c.icon} color={c.color} size={34} />
                    <span className="max-w-full truncate px-1">{c.name}</span>
                  </button>
                ))}
              </div>
              <Field label={mode === "expense" ? "扣款帳戶" : "入帳帳戶"}>
                <AccountSelect value={accountId} onChange={setAccountId} accounts={accounts} />
              </Field>
            </>
          ) : (
            <>
              <Field label="轉出帳戶">
                <AccountSelect value={accountId} onChange={setAccountId} accounts={accounts} />
              </Field>
              <Field label="轉入帳戶">
                <AccountSelect
                  value={toAccountId}
                  onChange={setToAccountId}
                  accounts={accounts.filter((a) => a.id !== accountId)}
                  placeholder="選擇轉入帳戶"
                />
              </Field>
              {crossCurrency && (
                <Field label={`轉入金額（${toAcc!.currency}）`}>
                  <input
                    inputMode="decimal"
                    value={amountIn}
                    onChange={(e) => setAmountIn(e.target.value.replace(/[^\d.]/g, ""))}
                    className="num w-full bg-transparent text-right outline-none"
                    placeholder="實際入帳金額"
                  />
                </Field>
              )}
              <Field label="手續費">
                <input
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ""))}
                  className="num w-full bg-transparent text-right outline-none"
                  placeholder="0"
                />
              </Field>
            </>
          )}

          <Field label="名稱">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full bg-transparent text-right outline-none placeholder:text-muted"
              placeholder={mode === "transfer" ? "轉帳" : "選填"}
              maxLength={100}
            />
          </Field>

          <button
            type="button"
            onClick={() => setMore((x) => !x)}
            className="mt-3 flex items-center gap-1 px-1 text-sm text-muted"
            aria-expanded={more}
          >
            日期與備註
            <ChevronDown size={16} className={more ? "rotate-180" : ""} />
            {!more && <span className="ml-1 text-xs">（{date === localDate() ? "今天" : date} {time}）</span>}
          </button>
          {more && (
            <div className="mt-2 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-xl bg-surface px-3 text-sm" aria-label="日期" />
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="rounded-xl bg-surface px-3 text-sm" aria-label="時間" />
              </div>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="備註"
                className="w-full rounded-xl bg-surface px-3 py-2 text-sm outline-none placeholder:text-muted"
                maxLength={1000}
              />
            </div>
          )}

          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <div className="mt-5 grid grid-cols-[1fr_2fr] gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(true)}
              className="h-12 rounded-xl bg-surface text-sm font-medium disabled:opacity-50"
            >
              再記一筆
            </button>
            <button type="submit" disabled={busy} className="h-12 rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
              {busy ? "儲存中…" : "儲存"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="mt-2 flex h-12 items-center gap-3 rounded-xl bg-surface px-4 text-sm focus-within:ring-2 focus-within:ring-accent [&_:focus-visible]:outline-none">
      <span className="shrink-0 text-muted">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </label>
  );
}

function AccountSelect({
  value,
  onChange,
  accounts,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  accounts: { id: string; name: string; currency: string }[];
  placeholder?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full appearance-none bg-transparent text-right outline-none"
      dir="rtl"
    >
      {placeholder && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
          {a.currency !== "TWD" ? `（${a.currency}）` : ""}
        </option>
      ))}
    </select>
  );
}
