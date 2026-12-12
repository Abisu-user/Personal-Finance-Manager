"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { AccountSelect, CategorySelect, Labeled, fieldClass } from "@/components/scheduled/fields";
import { Money } from "@/components/ui/money";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategories, useInstallmentPlans } from "@/hooks/use-finance-data";
import {
  cancelInstallment,
  createInstallmentPlan,
  deleteInstallmentPlan,
  payOffInstallment,
  updateInstallmentPlan,
} from "@/lib/db/scheduled";
import type { Account, InstallmentPlan } from "@/lib/domain/types";
import { installmentProgress, installmentSchedule } from "@/lib/finance/recurring";
import { dec, isValidDecimal } from "@/lib/money/decimal";
import { formatDateLabel, localDate } from "@/lib/utils/time";

const STATUS = { active: "進行中", completed: "已完成", cancelled: "已取消" } as const;

export default function InstallmentsPage() {
  const plans = useInstallmentPlans();
  const accounts = useAccounts();
  const [editing, setEditing] = useState<InstallmentPlan | "new" | null>(null);
  const accOf = (id: string) => accounts?.find((a) => a.id === id);

  return (
    <div>
      <PageHeader
        title="分期付款"
        action={
          <button onClick={() => setEditing("new")} className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white">
            <Plus size={16} />
            新增
          </button>
        }
      />
      {plans && plans.length === 0 && (
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">還沒有分期付款。</p>
      )}
      <ul className="space-y-3">
        {(plans ?? []).map((p) => {
          const cur = accOf(p.accountId)?.currency ?? "TWD";
          const g = installmentProgress(p, cur);
          return (
            <li key={p.id}>
              <button onClick={() => setEditing(p)} className={`w-full rounded-2xl bg-surface p-4 text-left ${p.status !== "active" ? "opacity-70" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{p.title}</div>
                    <div className="truncate text-xs text-muted">
                      {accOf(p.accountId)?.name ?? "已刪除帳戶"}・{STATUS[p.status]}
                    </div>
                  </div>
                  <Money value={p.totalAmount} currency={cur} className="shrink-0 text-sm" />
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${(g.paidPeriods / p.periods) * 100}%` }} />
                </div>
                <div className="mt-2 flex justify-between text-xs text-muted">
                  <span>
                    已付 {g.paidPeriods}/{p.periods} 期
                  </span>
                  {p.status === "active" && g.next ? (
                    <span>
                      下期 {formatDateLabel(g.next.date)} <Money value={g.next.total} currency={cur} />
                    </span>
                  ) : null}
                </div>
                {p.status === "active" && (
                  <div className="mt-1 text-xs text-muted">
                    剩餘 <Money value={g.remainingAmount} currency={cur} />（{g.remainingPeriods} 期）
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        分期不會在購買當天把總額算進支出：每一期到期時自動記一筆支出（信用卡分期＝當期出帳、增加卡片欠款），繳卡費照一般繳款處理，不會重複計算。手續費記在「手續費」分類，平均分攤到各期；除不盡的尾差放在最後一期。
      </p>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "新增分期" : "分期明細"}>
        {editing === "new" && <PlanEditor onDone={() => setEditing(null)} />}
        {editing && editing !== "new" && <PlanDetail key={editing.id} plan={editing} account={accOf(editing.accountId)} onDone={() => setEditing(null)} />}
      </Sheet>
    </div>
  );
}

function PlanEditor({ onDone }: { onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const accounts = (useAccounts() ?? []).filter((a) => a.isActive && !a.isArchived);
  const categories = useCategories() ?? [];
  const [title, setTitle] = useState("");
  const [total, setTotal] = useState("");
  const [periods, setPeriods] = useState("12");
  const [fee, setFee] = useState("");
  const [firstDate, setFirstDate] = useState(localDate());
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const acc = accounts.find((a) => a.id === accountId);
  const preview = useMemo(() => {
    const n = Number(periods);
    if (!isValidDecimal(total) || !dec(total).gt(0) || !Number.isInteger(n) || n < 2 || n > 120) return null;
    return installmentSchedule({ totalAmount: total, periods: n, fee: isValidDecimal(fee) ? fee : "0", firstDate }, acc?.currency);
  }, [total, periods, fee, firstDate, acc?.currency]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!isValidDecimal(total)) return setError("請輸入分期金額");
    if (fee && !isValidDecimal(fee)) return setError("手續費格式錯誤");
    setBusy(true);
    setError(null);
    try {
      await createInstallmentPlan(db, {
        title: title.trim(),
        totalAmount: total,
        periods: Number(periods),
        fee: fee || "0",
        firstDate,
        accountId,
        categoryId,
        note: note.trim(),
      });
      toast({ message: "已建立分期" });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "建立失敗");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <Labeled label="名稱">
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} placeholder="例如：手機" className={fieldClass} />
      </Labeled>
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="原始金額（本金）">
          <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^\d.]/g, ""))} placeholder="0" className={`num ${fieldClass}`} />
        </Labeled>
        <Labeled label="期數">
          <input inputMode="numeric" value={periods} onChange={(e) => setPeriods(e.target.value.replace(/\D/g, "").slice(0, 3))} className={`num ${fieldClass}`} />
        </Labeled>
        <Labeled label="手續費總額（選填）">
          <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ""))} placeholder="0" className={`num ${fieldClass}`} />
        </Labeled>
        <Labeled label="第一期日期">
          <input type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} className={fieldClass} aria-label="第一期日期" />
        </Labeled>
      </div>
      <AccountSelect label="扣款帳戶（信用卡分期選信用卡）" value={accountId} onChange={setAccountId} accounts={accounts} />
      <CategorySelect value={categoryId} onChange={setCategoryId} categories={categories} kind="expense" />
      <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="備註（選填）" className={fieldClass} />
      {preview && (
        <p className="rounded-xl bg-surface-2/50 px-3 py-2 text-xs text-muted">
          每期 <Money value={preview[0].total} currency={acc?.currency} />
          {!preview[preview.length - 1].total.eq(preview[0].total) && (
            <>
              ，最後一期 <Money value={preview[preview.length - 1].total} currency={acc?.currency} />
            </>
          )}
          ，最後一期 {preview[preview.length - 1].date}。
          {firstDate < localDate() && " 第一期在今天以前，儲存後會補記已到期的各期。"}
        </p>
      )}
      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
      <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
        建立分期
      </button>
    </form>
  );
}

function PlanDetail({ plan, account, onDone }: { plan: InstallmentPlan; account?: Account; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const cur = account?.currency ?? "TWD";
  const g = installmentProgress(plan, cur);
  const payments = useLiveQuery(
    async () => (await db.transactions.where("installmentPlanId").equals(plan.id).toArray()).filter((t) => !t.deletedAt).sort((a, b) => a.occurredDate.localeCompare(b.occurredDate)),
    [db, plan.id],
  );
  const [title, setTitle] = useState(plan.title);
  const [mode, setMode] = useState<"none" | "payoff" | "cancel" | "delete">("none");
  const [payFee, setPayFee] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setBusy(false);
      setMode("none");
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex gap-2">
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} className={fieldClass} aria-label="名稱" />
        {title.trim() !== plan.title && (
          <button onClick={() => void run(() => updateInstallmentPlan(db, plan.id, { title: title.trim() }), "已儲存")} className="shrink-0 rounded-xl bg-accent px-4 font-semibold text-white">
            儲存
          </button>
        )}
      </div>
      <dl className="divide-y divide-line rounded-xl bg-surface-2/50">
        {[
          ["狀態", STATUS[plan.status]],
          ["扣款帳戶", account?.name ?? "已刪除帳戶"],
          ["原始金額", <Money key="t" value={plan.totalAmount} currency={cur} />],
          ["手續費", <Money key="f" value={plan.fee} currency={cur} />],
          ["每期", <Money key="p" value={g.perPeriod} currency={cur} />],
          ["已付期數", `${g.paidPeriods} / ${plan.periods}`],
          ["剩餘期數", String(g.remainingPeriods)],
          ["剩餘金額", <Money key="r" value={g.remainingAmount} currency={cur} />],
        ].map(([k, v]) => (
          <div key={String(k)} className="flex justify-between gap-4 px-3 py-2">
            <dt className="text-muted">{k}</dt>
            <dd className="text-right">{v}</dd>
          </div>
        ))}
      </dl>
      {payments && payments.length > 0 && (
        <details className="rounded-xl bg-surface-2/50 px-3 py-2">
          <summary className="cursor-pointer text-muted">付款紀錄（{payments.length} 筆）</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {payments.map((t) => (
              <li key={t.id} className="flex justify-between gap-2">
                <span className="truncate">
                  {t.occurredDate} {t.title}
                </span>
                <Money value={t.entries.filter((e) => e.role === "expense").reduce((s, e) => s.plus(dec(e.amount)), dec(0))} currency={cur} />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">要修改某一期的金額，請到「記帳」找到該筆交易編輯。</p>
        </details>
      )}
      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-danger">{error}</p>}

      {plan.status === "active" && mode === "payoff" && (
        <div className="space-y-2 rounded-xl bg-surface-2/50 p-3">
          <p className="text-xs text-muted">
            今天一次記入剩餘本金 <Money value={g.remainingPrincipal} currency={cur} />。未到期的手續費通常免收；如銀行仍有收取請填入。
          </p>
          <input inputMode="decimal" value={payFee} onChange={(e) => setPayFee(e.target.value.replace(/[^\d.]/g, ""))} placeholder="提前清償手續費（選填）" className={`num ${fieldClass}`} aria-label="提前清償手續費" />
          <button disabled={busy} onClick={() => void run(() => payOffInstallment(db, plan.id, { fee: payFee || "0", date: localDate() }), "已提前清償")} className="h-11 w-full rounded-xl bg-accent font-semibold text-white disabled:opacity-50">
            確認提前清償
          </button>
        </div>
      )}
      {plan.status === "active" && mode !== "payoff" && (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => setMode("payoff")} className="h-10 rounded-xl bg-surface-2">
            提前清償
          </button>
          <button onClick={() => setMode("cancel")} className="h-10 rounded-xl bg-surface-2">
            取消分期
          </button>
        </div>
      )}
      {plan.generatedPeriods === 0 && (
        <button onClick={() => setMode("delete")} className="h-10 w-full rounded-xl bg-danger/10 font-medium text-danger">
          刪除分期
        </button>
      )}
      <ConfirmSheet
        open={mode === "cancel"}
        title={`取消「${plan.title}」分期？`}
        message="之後的期數不會再記帳；已經記好的各期保留。"
        confirmLabel="取消分期"
        danger
        onClose={() => setMode("none")}
        onConfirm={() => void run(() => cancelInstallment(db, plan.id), "已取消分期")}
      />
      <ConfirmSheet
        open={mode === "delete"}
        title={`刪除「${plan.title}」？`}
        message="這個分期還沒有任何付款紀錄，刪除後不再顯示。"
        confirmLabel="刪除"
        danger
        onClose={() => setMode("none")}
        onConfirm={() => void run(() => deleteInstallmentPlan(db, plan.id), "已刪除分期")}
      />
    </div>
  );
}
