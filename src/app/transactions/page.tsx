"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { KIND_LABEL, TransactionRow, txAccountNames, txCategory } from "@/components/transactions/transaction-row";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { Money } from "@/components/ui/money";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategoryMap, useTransactionsInRange } from "@/hooks/use-finance-data";
import { deleteTransactions, restoreTransactions } from "@/lib/db/repository";
import type { Transaction } from "@/lib/domain/types";
import { displayAmount, summarizePeriod } from "@/lib/finance/ledger";
import { formatDateLabel, localDate, monthRange, shiftMonth } from "@/lib/utils/time";

type Filter = "all" | "income" | "expense" | "transfer" | "investment";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "income", label: "收入" },
  { key: "expense", label: "支出" },
  { key: "transfer", label: "轉帳" },
  { key: "investment", label: "投資" },
];

function matchFilter(t: Transaction, f: Filter) {
  switch (f) {
    case "all":
      return true;
    case "income":
      return t.kind === "income" || t.kind === "dividend";
    case "expense":
      return t.kind === "expense" || t.kind === "refund";
    case "transfer":
      return t.kind === "transfer" || t.kind === "card_payment" || t.kind === "fx_exchange";
    case "investment":
      return t.kind.startsWith("investment") || t.kind === "dividend";
  }
}

export default function TransactionsPage() {
  const { db } = useApp();
  const toast = useToast();
  const [month, setMonth] = useState(() => monthRange(localDate()).from);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Transaction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { from, to } = monthRange(month);
  const txs = useTransactionsInRange(from, to);
  const accountsRaw = useAccounts();
  const accounts = useMemo(() => accountsRaw ?? [], [accountsRaw]);
  const cats = useCategoryMap();

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (txs ?? []).filter((t) => {
      if (!matchFilter(t, filter)) return false;
      if (!q) return true;
      const hay = [t.title, t.note, txCategory(t, cats)?.name ?? "", ...txAccountNames(t, accounts)]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [txs, filter, query, cats, accounts]);

  const groups = useMemo(() => {
    const m = new Map<string, Transaction[]>();
    for (const t of visible) m.set(t.occurredDate, [...(m.get(t.occurredDate) ?? []), t]);
    return [...m.entries()];
  }, [visible]);

  const summary = useMemo(() => summarizePeriod(txs ?? [], from, to), [txs, from, to]);
  const [y, m] = month.split("-").map(Number);

  async function onDelete(t: Transaction) {
    try {
      await deleteTransactions(db, [t.id]);
      setSelected(null);
      toast({
        message: "已刪除 1 筆交易",
        action: { label: "復原", onClick: () => void restoreTransactions(db, [t.id]) },
      });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "刪除失敗", tone: "error" });
    }
  }

  return (
    <div>
      <PageHeader
        title="記帳"
        action={
          <div className="flex items-center gap-1">
            <button className="rounded-full p-2 hover:bg-surface-2" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="上個月">
              <ChevronLeft size={18} />
            </button>
            <span className="num w-20 text-center text-sm font-medium">
              {y}/{String(m).padStart(2, "0")}
            </span>
            <button className="rounded-full p-2 hover:bg-surface-2" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="下個月">
              <ChevronRight size={18} />
            </button>
          </div>
        }
      />

      <div className="flex gap-4 px-1 pb-3 text-sm">
        <span className="text-muted">
          收入 <Money value={summary.income} tone="income" />
        </span>
        <span className="text-muted">
          支出 <Money value={summary.expense} className="text-ink" />
        </span>
      </div>

      <label className="flex h-10 items-center gap-2 rounded-xl bg-surface px-3">
        <Search size={16} className="text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜尋名稱、備註、分類、帳戶"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
        />
      </label>

      <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`h-8 shrink-0 rounded-full px-3.5 text-sm ${
              filter === f.key ? "bg-ink text-bg" : "bg-surface text-muted"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-4">
        {txs && groups.length === 0 && (
          <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
            {query || filter !== "all" ? "沒有符合條件的交易。" : "這個月還沒有記帳。"}
          </p>
        )}
        {groups.map(([date, list]) => (
          <section key={date}>
            <h3 className="mb-1.5 px-1 text-xs font-medium text-muted">{formatDateLabel(date)}</h3>
            <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
              {list.map((t) => (
                <TransactionRow key={t.id} tx={t} categories={cats} accounts={accounts} onClick={() => setSelected(t)} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <Sheet open={!!selected} onClose={() => setSelected(null)} title="交易明細">
        {selected && (
          <div>
            <div className="py-2 text-center">
              <div className="text-sm text-muted">{KIND_LABEL[selected.kind]}</div>
              <Money
                value={displayAmount(selected).amount}
                currency={selected.entries[0]?.currency}
                className="mt-1 block text-3xl font-semibold"
              />
            </div>
            <dl className="mt-3 divide-y divide-line rounded-xl bg-surface-2/50 text-sm">
              {[
                ["名稱", selected.title || "—"],
                ["分類", txCategory(selected, cats)?.name ?? "—"],
                ["帳戶", txAccountNames(selected, accounts).join(" → ")],
                ["時間", `${selected.occurredDate} ${selected.occurredAt.slice(11, 16)}`],
                ["備註", selected.note || "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 px-3 py-2.5">
                  <dt className="text-muted">{k}</dt>
                  <dd className="text-right break-all">{v}</dd>
                </div>
              ))}
            </dl>
            <button
              onClick={() => setConfirmDelete(true)}
              className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-danger/10 text-sm font-semibold text-danger"
            >
              <Trash2 size={16} />
              刪除交易
            </button>
          </div>
        )}
      </Sheet>
      <ConfirmSheet
        open={confirmDelete}
        title="刪除這筆交易？"
        message="帳戶餘額與統計會一起更新。刪除後幾秒內可以復原。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => selected && void onDelete(selected)}
      />
    </div>
  );
}
