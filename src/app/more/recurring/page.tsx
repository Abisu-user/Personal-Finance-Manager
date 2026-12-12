"use client";

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { AccountSelect, CategorySelect, Labeled, Toggle, fieldClass } from "@/components/scheduled/fields";
import { PendingList } from "@/components/scheduled/pending-list";
import { Money } from "@/components/ui/money";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategories, useInvestmentAssets, useRecurringRules } from "@/hooks/use-finance-data";
import {
  createRecurringRule,
  deleteRecurringRule,
  pendingOccurrences,
  updateRecurringRule,
  type RecurringRuleInput,
} from "@/lib/db/scheduled";
import type { RecurringRule } from "@/lib/domain/types";
import { describeSchedule, nextOccurrence } from "@/lib/finance/recurring";
import { isValidDecimal } from "@/lib/money/decimal";
import { formatDateLabel, localDate } from "@/lib/utils/time";

const KIND_LABEL = { expense: "支出", income: "收入", transfer: "轉帳", investment_buy: "定期定額" } as const;

export default function RecurringPage() {
  const rules = useRecurringRules();
  const accounts = useAccounts();
  const [editing, setEditing] = useState<RecurringRule | "new" | null>(null);
  const today = localDate();
  const pending = useMemo(() => pendingOccurrences(rules ?? [], today), [rules, today]);
  const accName = (id: string | null) => accounts?.find((a) => a.id === id)?.name ?? "已刪除帳戶";
  const assets = useInvestmentAssets();
  const assetName = (id: string | null) => assets?.find((a) => a.id === id)?.symbol ?? "已刪除股票";

  return (
    <div>
      <PageHeader
        title="重複交易"
        action={
          <button onClick={() => setEditing("new")} className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white">
            <Plus size={16} />
            新增
          </button>
        }
      />
      {pending.length > 0 && (
        <section className="mb-4">
          <h2 className="mb-2 px-1 text-sm font-semibold">待確認</h2>
          <PendingList items={pending} />
        </section>
      )}
      {rules && rules.length === 0 && (
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
          還沒有重複交易。
          <br />
          例如薪資、房租、訂閱、電話費、股票定期定額都可以設定，到期會自動記帳或提醒你確認。
        </p>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {(rules ?? []).map((r) => {
          const next = nextOccurrence(r, today);
          return (
            <li key={r.id}>
              <button onClick={() => setEditing(r)} className={`flex w-full items-center gap-3 px-4 py-3 text-left ${r.isPaused ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{r.title || KIND_LABEL[r.kind]}</div>
                  <div className="truncate text-xs text-muted">
                    {describeSchedule(r)}・{r.kind === "investment_buy" ? `${assetName(r.assetId)}・${accName(r.accountId)}` : r.kind === "transfer" ? `${accName(r.accountId)} → ${accName(r.toAccountId)}` : accName(r.accountId)}
                  </div>
                  <div className="truncate text-xs text-muted">
                    {r.isPaused ? "已暫停" : next ? `下次 ${formatDateLabel(next, today)}・${r.autoCreate ? "自動記帳" : "需確認"}` : "已結束"}
                  </div>
                </div>
                <Money value={r.amount} tone={r.kind === "income" ? "income" : "plain"} className="shrink-0 text-sm" />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        每月 29–31 日的規則遇到較短的月份會在月底記帳；2/29 的每年規則在非閏年記在 2/28。很久沒開 App 時，重新開啟會補齊應記的交易（每條規則一次最多補 400 筆）。自動記帳的交易可以照常修改或刪除，刪除後不會再補回。
      </p>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "新增重複交易" : "編輯重複交易"}>
        {editing && <RuleEditor key={editing === "new" ? "new" : editing.id} rule={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />}
      </Sheet>
    </div>
  );
}

function RuleEditor({ rule, onDone }: { rule?: RecurringRule; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const allAccounts = useAccounts() ?? [];
  const categories = useCategories() ?? [];
  const assets = (useInvestmentAssets() ?? []).filter((a) => !a.isArchived || a.id === rule?.assetId);
  const accounts = allAccounts.filter((a) => (a.isActive && !a.isArchived) || a.id === rule?.accountId || a.id === rule?.toAccountId);
  const [kind, setKind] = useState<RecurringRule["kind"]>(rule?.kind ?? "expense");
  const [title, setTitle] = useState(rule?.title ?? "");
  const [amount, setAmount] = useState(rule?.amount ?? "");
  const [accountId, setAccountId] = useState(rule?.accountId ?? "");
  const [toAccountId, setToAccountId] = useState(rule?.toAccountId ?? "");
  const [categoryId, setCategoryId] = useState(rule?.categoryId ?? "");
  const [assetId, setAssetId] = useState(rule?.assetId ?? "");
  const invest = kind === "investment_buy";
  const [frequency, setFrequency] = useState<RecurringRule["frequency"]>(rule?.frequency ?? "monthly");
  const [interval, setInterval] = useState(String(rule?.interval ?? 1));
  const [startDate, setStartDate] = useState(rule?.startDate ?? localDate());
  const [endDate, setEndDate] = useState(rule?.endDate ?? "");
  const [autoCreate, setAutoCreate] = useState(rule?.autoCreate ?? false);
  const [isPaused, setPaused] = useState(rule?.isPaused ?? false);
  const [note, setNote] = useState(rule?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const pastStart = !rule && startDate < localDate();

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!isValidDecimal(amount)) return setError("請輸入金額");
    const input: RecurringRuleInput = {
      title:
        title.trim() ||
        (kind === "transfer"
          ? "轉帳"
          : invest
            ? `${assets.find((a) => a.id === assetId)?.symbol ?? ""} 定期定額`
            : (categories.find((c) => c.id === categoryId)?.name ?? "")),
      kind,
      amount,
      accountId,
      toAccountId: kind === "transfer" ? toAccountId || null : null,
      categoryId: kind === "transfer" || invest ? null : categoryId || null,
      assetId: invest ? assetId || null : null,
      startDate,
      endDate: endDate || null,
      frequency,
      interval: Number(interval || 1),
      autoCreate: invest ? false : autoCreate,
      isPaused,
      note: note.trim(),
      tagIds: rule?.tagIds ?? [],
    };
    setBusy(true);
    setError(null);
    try {
      if (rule) await updateRecurringRule(db, rule.id, input);
      else await createRecurringRule(db, input);
      toast({ message: rule ? "已儲存" : "已建立重複交易" });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗");
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface-2 p-1" role="tablist">
          {(["expense", "income", "transfer", "investment_buy"] as const).map((k) => (
            <button type="button" role="tab" aria-selected={kind === k} key={k} onClick={() => setKind(k)}
              className={`h-8 rounded-lg text-sm ${kind === k ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="名稱">
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} placeholder="例如：房租" className={fieldClass} />
          </Labeled>
          <Labeled label={invest ? "每期投入金額" : "金額"}>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} placeholder="0" className={`num ${fieldClass}`} />
          </Labeled>
        </div>
        {invest && (
          <Labeled label="股票">
            <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className={fieldClass} aria-label="股票">
              <option value="" disabled>
                {assets.length ? "選擇股票" : "請先到「投資」新增股票"}
              </option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.symbol} {a.name}
                </option>
              ))}
            </select>
          </Labeled>
        )}
        <AccountSelect label={kind === "income" ? "入帳帳戶" : kind === "transfer" ? "轉出帳戶" : "扣款帳戶"} value={accountId} onChange={setAccountId} accounts={invest ? accounts.filter((a) => a.type !== "credit_card" && a.type !== "other_liability") : accounts} />
        {invest ? null : kind === "transfer" ? (
          <AccountSelect label="轉入帳戶（選信用卡＝自動繳卡費）" value={toAccountId} onChange={setToAccountId} accounts={accounts.filter((a) => a.id !== accountId)} />
        ) : (
          <CategorySelect value={categoryId} onChange={setCategoryId} categories={categories} kind={kind as "income" | "expense"} />
        )}
        <Labeled label="重複週期">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-sm">每</span>
            <input inputMode="numeric" value={interval} onChange={(e) => setInterval(e.target.value.replace(/\D/g, "").slice(0, 3))} className={`num shrink-0 ${fieldClass}`} style={{ width: "4rem" }} aria-label="間隔" />
            <select value={frequency} onChange={(e) => setFrequency(e.target.value as RecurringRule["frequency"])} className={fieldClass} aria-label="重複頻率">
              <option value="daily">天</option>
              <option value="weekly">週</option>
              <option value="monthly">個月</option>
              <option value="yearly">年</option>
            </select>
          </div>
        </Labeled>
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="開始日期（第一次）">
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={fieldClass} aria-label="開始日期" />
          </Labeled>
          <Labeled label="結束日期（選填）">
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={fieldClass} aria-label="結束日期" />
          </Labeled>
        </div>
        {invest ? (
          <p className="rounded-xl bg-surface-2/50 px-3 py-2 text-xs leading-relaxed text-muted">
            每期成交股數與價格都不同，到期時會請你確認並填入實際成交資料（可先帶入參考價）。買入不算支出，會增加持股。
          </p>
        ) : (
          <Toggle label="到期自動記帳" hint="關閉時，到期會列在「待確認」，可修改這一次的金額" checked={autoCreate} onChange={setAutoCreate} />
        )}
        {rule && <Toggle label="暫停" hint="暫停期間不記帳；恢復後會補上暫停期間的各次" checked={isPaused} onChange={setPaused} />}
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="備註（選填）" className={fieldClass} />
        {pastStart && <p className="text-xs text-muted">開始日期在今天以前：儲存後會補上從開始日到今天的各次{autoCreate && !invest ? "（自動記帳）" : "（列在待確認）"}。</p>}
        {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
          {rule ? "儲存" : "建立"}
        </button>
        {rule && (
          <button type="button" onClick={() => setConfirmDel(true)} className="h-10 w-full rounded-xl bg-danger/10 text-sm font-medium text-danger">
            刪除這個重複交易
          </button>
        )}
      </form>
      <ConfirmSheet
        open={confirmDel}
        title={`刪除「${rule?.title}」？`}
        message="之後不會再自動記帳；已經記好的交易會保留。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDel(false)}
        onConfirm={async () => {
          if (!rule) return;
          await deleteRecurringRule(db, rule.id);
          toast({ message: "已刪除重複交易" });
          onDone();
        }}
      />
    </>
  );
}
