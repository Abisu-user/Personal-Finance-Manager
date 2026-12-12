"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { CategoryIcon } from "@/components/ui/category-icon";
import { useToast } from "@/components/ui/toast";
import { AttachmentPicker } from "@/components/transactions/attachments";
import { TagChips } from "@/components/transactions/tag-picker";
import { useAccounts, useCategories, useTags } from "@/hooks/use-finance-data";
import { createTransaction, updateSettings, updateTransaction } from "@/lib/db/repository";
import { addAttachments } from "@/lib/attachments";
import type { Account, CategoryKind } from "@/lib/domain/types";
import { buildExpenseEntries, buildIncomeEntries, buildTransferEntries } from "@/lib/finance/ledger";
import type { FormMode, TransactionFormValues } from "@/lib/finance/form";
import { dec, toStr } from "@/lib/money/decimal";
import { quickEntrySchema } from "@/lib/validation/transaction";
import { localDate, localTime, toOccurredAt } from "@/lib/utils/time";

const MODES: { key: FormMode; label: string }[] = [
  { key: "expense", label: "支出" },
  { key: "income", label: "收入" },
  { key: "transfer", label: "轉帳" },
];

const onlyDecimal = (v: string) => v.replace(/[^\d.]/g, "");

/**
 * 收入／支出／轉帳表單。新增、編輯、複製共用。
 * - editId：有值時為編輯既有交易
 * - initial：編輯或複製時的初始值
 * - extraTabs：新增頁額外的分頁（例如「投資交易」）
 */
export function TransactionForm({
  editId,
  initial,
  onSaved,
  extraTab,
}: {
  editId?: string;
  initial?: TransactionFormValues;
  onSaved: (addAnother: boolean) => void;
  extraTab?: { label: string; content: React.ReactNode };
}) {
  const { db, settings } = useApp();
  const toast = useToast();
  const allAccounts = useAccounts();
  const categories = useCategories();
  const tags = useTags();

  const [mode, setMode] = useState<FormMode | "extra">(initial?.mode ?? "expense");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [catChoice, setCatChoice] = useState<Partial<Record<CategoryKind, string>>>(() =>
    initial?.categoryId && initial.mode !== "transfer" ? { [initial.mode]: initial.categoryId } : {},
  );
  const [accountChoice, setAccountId] = useState(initial?.accountId ?? "");
  const [toAccountId, setToAccountId] = useState(initial?.toAccountId ?? "");
  const [amountIn, setAmountIn] = useState(initial?.amountIn ?? "");
  const [fee, setFee] = useState(initial?.fee ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initial?.tagIds ?? []);
  const [photos, setPhotos] = useState<File[]>([]);
  const [date, setDate] = useState(() => initial?.date ?? localDate());
  const [time, setTime] = useState(() => initial?.time ?? localTime());
  const [more, setMore] = useState(Boolean(initial && (initial.note || initial.tagIds.length)) || Boolean(editId));
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);

  // 可選帳戶：啟用中且未封存；編輯時保留原本使用的帳戶（即使已封存），避免被默默換掉
  const keepIds = useMemo(() => new Set([initial?.accountId, initial?.toAccountId].filter(Boolean)), [initial]);
  const accounts = useMemo(
    () => (allAccounts ?? []).filter((a) => (a.isActive && !a.isArchived) || keepIds.has(a.id)),
    [allAccounts, keepIds],
  );

  const kind: CategoryKind = mode === "income" ? "income" : "expense";
  const kindCats = useMemo(() => (categories ?? []).filter((c) => c.kind === kind), [categories, kind]);
  // 優先順序：本次手動選擇 → 設定的預設分類 → 上次使用的分類
  const defaultCat = kind === "expense" ? settings?.defaultExpenseCategoryId : settings?.defaultIncomeCategoryId;
  const prefCat = catChoice[kind] ?? (usableId(defaultCat) || settings?.lastUsedCategoryId?.[kind]);
  const usable = (id: string | null | undefined) => {
    const c = kindCats.find((x) => x.id === id);
    if (!c) return undefined;
    // 明確選擇（含編輯時原本的分類）即使已隱藏也保留；預設值只採用可見分類
    if (id === catChoice[kind]) return c;
    return !c.isHidden && !c.isArchived ? c : undefined;
  };
  function usableId(id: string | null | undefined) {
    return id && kindCats.some((c) => c.id === id && !c.isHidden && !c.isArchived) ? id : undefined;
  }
  const topCats = kindCats.filter((c) => !c.parentId && !c.isHidden && !c.isArchived);
  const chosen = usable(prefCat) ?? topCats[0];
  const categoryId = chosen?.id ?? "";
  const parentId = chosen?.parentId ?? chosen?.id ?? "";
  const parentCat = kindCats.find((c) => c.id === parentId);
  const children = kindCats.filter(
    (c) => c.parentId === parentId && ((!c.isHidden && !c.isArchived) || c.id === categoryId),
  );
  // 被隱藏或封存但目前選取的頂層分類也要顯示
  const shownTop = parentCat && !topCats.includes(parentCat) ? [...topCats, parentCat] : topCats;
  const setCategoryId = (id: string) => setCatChoice((x) => ({ ...x, [kind]: id }));

  const prefAccount = settings?.defaultAccountId ?? settings?.lastUsedAccountId;
  // 繳卡費等「已指定轉入帳戶」時，預設轉出帳戶避開轉入帳戶本身與負債帳戶
  const payFrom = initial?.toAccountId && !initial.accountId
    ? accounts.filter((a) => a.id !== initial.toAccountId && a.type !== "credit_card" && a.type !== "other_liability")
    : accounts;
  const accountId =
    accounts.find((a) => a.id === accountChoice)?.id ??
    payFrom.find((a) => a.id === prefAccount)?.id ??
    payFrom[0]?.id ??
    accounts[0]?.id ??
    "";
  const fromAcc = accounts.find((a) => a.id === accountId);
  const toAcc = accounts.find((a) => a.id === toAccountId);
  const crossCurrency = mode === "transfer" && fromAcc && toAcc && fromAcc.currency !== toAcc.currency;
  const feeCategory = categories?.find((c) => c.systemKey === "fee");
  const baseCurrency = settings?.baseCurrency ?? "TWD";

  function reset() {
    setAmount("");
    setTitle("");
    setNote("");
    setFee("");
    setAmountIn("");
    setTagIds([]);
    setPhotos([]);
    setError(null);
    setDate(localDate());
    setTime(localTime());
    amountRef.current?.focus();
  }

  async function save(addAnother: boolean) {
    if (saving.current || mode === "extra") return; // 防止連點重複記帳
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
        : { kind: mode, amount, accountId, categoryId, date, time, title, note };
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
      const validTags = tagIds.filter((id) => tags?.some((t) => t.id === id));
      let payload;
      if (v.kind === "transfer") {
        if (!fromAcc || !toAcc) throw new Error("請選擇帳戶");
        if (crossCurrency && !v.amountIn) throw new Error("跨幣別轉帳請輸入轉入金額");
        const isCard = toAcc.type === "credit_card";
        payload = {
          kind: isCard ? ("card_payment" as const) : ("transfer" as const),
          title: v.title || (isCard ? "信用卡繳款" : "轉帳"),
          occurredAt,
          occurredDate: v.date,
          note: v.note,
          tagIds: validTags,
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
        };
      } else {
        const acc = accounts.find((a) => a.id === v.accountId);
        if (!acc) throw new Error("請選擇帳戶");
        if (acc.currency !== baseCurrency)
          throw new Error("外幣帳戶收支需要匯率，將於 Phase 6 開放；目前請使用主要貨幣帳戶");
        const build = v.kind === "expense" ? buildExpenseEntries : buildIncomeEntries;
        payload = {
          kind: v.kind,
          title: v.title,
          occurredAt,
          occurredDate: v.date,
          note: v.note,
          tagIds: validTags,
          fxRate: null,
          entries: build({ accountId: acc.id, categoryId: v.categoryId, amount: v.amount, currency: acc.currency }),
        };
      }
      let txId = editId;
      if (editId) await updateTransaction(db, editId, payload);
      else txId = (await createTransaction(db, payload)).id;
      if (photos.length && txId) {
        try {
          await addAttachments(db, txId, photos);
        } catch (e) {
          // 交易已儲存；照片失敗只提示，不擋記帳（也不能停在表單，避免再按一次重複記帳）
          toast({ message: `交易已儲存，但照片未加入：${e instanceof Error ? e.message : "未知錯誤"}`, tone: "error" });
        }
      }
      if (!editId && v.kind !== "transfer") {
        await updateSettings(db, {
          lastUsedAccountId: v.accountId,
          lastUsedCategoryId: { ...(settings?.lastUsedCategoryId ?? {}), [v.kind]: v.categoryId },
        });
      }
      if (addAnother) reset();
      onSaved(addAnother);
    } catch (e) {
      setError(e instanceof Error ? e.message : "儲存失敗");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const tabs = [...MODES, ...(extraTab ? [{ key: "extra" as const, label: extraTab.label }] : [])];

  return (
    <div>
      <div role="tablist" className="grid gap-1 rounded-xl bg-surface p-1" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
        {tabs.map((m) => (
          <button
            key={m.key}
            type="button"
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

      {mode === "extra" ? (
        extraTab?.content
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
              autoFocus={!editId}
              inputMode="decimal"
              enterKeyHint="done"
              value={amount}
              onChange={(e) => setAmount(onlyDecimal(e.target.value))}
              placeholder="0"
              className={`num mt-1 block w-full bg-transparent text-4xl font-semibold outline-none placeholder:text-line ${
                mode === "income" ? "text-income" : ""
              }`}
              aria-label="金額"
            />
          </label>

          {mode !== "transfer" ? (
            <>
              <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6" role="radiogroup" aria-label="分類">
                {shownTop.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    role="radio"
                    aria-checked={parentId === c.id}
                    onClick={() => setCategoryId(c.id)}
                    className={`flex flex-col items-center gap-1 rounded-xl py-2 text-xs ${
                      parentId === c.id ? "bg-surface font-semibold ring-2 ring-accent" : "text-muted"
                    }`}
                  >
                    <CategoryIcon name={c.icon} color={c.color} size={34} />
                    <span className="max-w-full truncate px-1">{c.name}</span>
                  </button>
                ))}
              </div>
              {children.length > 0 && (
                <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4" aria-label="子分類">
                  <Chip active={categoryId === parentId} onClick={() => setCategoryId(parentId)}>
                    {parentCat?.name ?? "全部"}
                  </Chip>
                  {children.map((c) => (
                    <Chip key={c.id} active={categoryId === c.id} onClick={() => setCategoryId(c.id)}>
                      {c.name}
                    </Chip>
                  ))}
                </div>
              )}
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
                    onChange={(e) => setAmountIn(onlyDecimal(e.target.value))}
                    className="num w-full bg-transparent text-right outline-none"
                    placeholder="實際入帳金額"
                  />
                </Field>
              )}
              <Field label="手續費">
                <input
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => setFee(onlyDecimal(e.target.value))}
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
            日期、標籤與備註
            <ChevronDown size={16} className={more ? "rotate-180" : ""} />
            {!more && (
              <span className="ml-1 text-xs">
                （{date === localDate() ? "今天" : date} {time}
                {tagIds.length ? `・${tagIds.length} 個標籤` : ""}
                {photos.length ? `・${photos.length} 張照片` : ""}）
              </span>
            )}
          </button>
          {more && (
            <div className="mt-2 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full min-w-0 rounded-xl bg-surface px-3 text-sm" aria-label="日期" />
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-full min-w-0 rounded-xl bg-surface px-3 text-sm" aria-label="時間" />
              </div>
              <div className="rounded-xl bg-surface px-3 py-2.5">
                <div className="mb-2 text-xs text-muted">標籤</div>
                <TagChips value={tagIds} onChange={setTagIds} />
              </div>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="備註"
                className="w-full rounded-xl bg-surface px-3 py-2 text-sm outline-none placeholder:text-muted"
                maxLength={1000}
              />
              <AttachmentPicker transactionId={editId} staged={photos} onStage={setPhotos} />
            </div>
          )}

          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <div className={`mt-5 grid gap-2 ${editId ? "grid-cols-1" : "grid-cols-[1fr_2fr]"}`}>
            {!editId && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void save(true)}
                className="flex h-12 items-center justify-center gap-1 rounded-xl bg-surface text-sm font-medium disabled:opacity-50"
              >
                <Plus size={16} />
                再記一筆
              </button>
            )}
            <button type="submit" disabled={busy} className="h-12 rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
              {busy ? "儲存中…" : editId ? "儲存修改" : "儲存"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`h-8 shrink-0 rounded-full px-3.5 text-sm ${active ? "bg-ink text-bg" : "bg-surface text-muted"}`}
    >
      {children}
    </button>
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
  accounts: Account[];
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
          {a.isArchived ? "（已封存）" : ""}
        </option>
      ))}
    </select>
  );
}
