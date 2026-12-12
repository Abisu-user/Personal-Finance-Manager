"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Pencil, Search, SlidersHorizontal, Tags, Trash2, TrendingUp, Undo2, X } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { CategoryPicker } from "@/components/categories/category-picker";
import { KIND_LABEL, TransactionRow, txAccountNames, txCategory } from "@/components/transactions/transaction-row";
import { AttachmentStrip } from "@/components/transactions/attachments";
import { RefundSheet } from "@/components/transactions/refund-sheet";
import { TradeSheet } from "@/components/investments/trade-sheet";
import { convertExpenseToBuy } from "@/lib/db/investments";
import { TagChips } from "@/components/transactions/tag-picker";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { Money } from "@/components/ui/money";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategories, useCategoryMap, useInvestmentTrades, useTagMap, useTransactionsInRange } from "@/hooks/use-finance-data";
import { batchSetCategory, deleteTransactions, duplicateTransaction, restoreTransactions } from "@/lib/db/repository";
import type { Category, CategoryKind, Transaction } from "@/lib/domain/types";
import { editableMode } from "@/lib/finance/form";
import { displayAmount, summarizePeriod } from "@/lib/finance/ledger";
import {
  EMPTY_CRITERIA,
  activeFilterCount,
  filterTransactions,
  sortTransactions,
  type KindFilter,
  type SortKey,
  type TransactionCriteria,
} from "@/lib/finance/query";
import { formatDateLabel, localDate, monthRange, shiftMonth } from "@/lib/utils/time";

const KINDS: { key: KindFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "income", label: "收入" },
  { key: "expense", label: "支出" },
  { key: "transfer", label: "轉帳" },
  { key: "investment", label: "投資" },
];

const SORTS: { key: SortKey; label: string }[] = [
  { key: "date_desc", label: "最新日期" },
  { key: "date_asc", label: "最舊日期" },
  { key: "amount_desc", label: "金額高→低" },
  { key: "amount_asc", label: "金額低→高" },
  { key: "created_desc", label: "建立時間" },
];

type Range = { mode: "month"; month: string } | { mode: "custom"; from: string; to: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function rangeFromUrl(p: URLSearchParams): Range {
  const from = p.get("from") ?? "";
  const to = p.get("to") ?? "";
  if (DATE_RE.test(from) && DATE_RE.test(to) && from <= to) {
    const m = monthRange(from);
    return m.from === from && m.to === to ? { mode: "month", month: from } : { mode: "custom", from, to };
  }
  return { mode: "month", month: monthRange(localDate()).from };
}

function criteriaFromUrl(p: URLSearchParams): TransactionCriteria {
  const kind = p.get("kind");
  return {
    ...EMPTY_CRITERIA,
    kind: kind === "income" || kind === "expense" || kind === "transfer" || kind === "investment" ? kind : "all",
    accountIds: p.getAll("account"),
    categoryIds: p.getAll("category"),
    tagIds: p.getAll("tag"),
  };
}

/** 一次渲染的列數；捲到底部再載入下一批，避免大量交易時一次產生上千個節點 */
const PAGE = 100;

export default function TransactionsPage() {
  return (
    <Suspense fallback={<div className="h-14" aria-busy="true" />}>
      <TransactionsFromQuery />
    </Suspense>
  );
}

/** 網址參數改變時（例如從分析頁點選不同分類）重新套用篩選 */
function TransactionsFromQuery() {
  const q = useSearchParams();
  return <TransactionsScreen key={q.toString()} params={q} />;
}

function TransactionsScreen({ params }: { params: URLSearchParams }) {
  const { db } = useApp();
  const router = useRouter();
  const toast = useToast();
  // 從其他頁面帶入篩選：/transactions?account=&category=&tag=&kind=&from=&to=
  //（信用卡頁的「消費紀錄」、分析頁點選分類或日期）
  const [range, setRange] = useState<Range>(() => rangeFromUrl(params));
  const [criteria, setCriteria] = useState<TransactionCriteria>(() => criteriaFromUrl(params));
  const [sort, setSort] = useState<SortKey>("date_desc");
  const [filterOpen, setFilterOpen] = useState(false);
  const [detail, setDetail] = useState<Transaction | null>(null);
  const [refundOf, setRefundOf] = useState<Transaction | null>(null);
  const [convertOf, setConvertOf] = useState<Transaction | null>(null);
  const investTrades = useInvestmentTrades();
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [recatOpen, setRecatOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  const { from, to } = range.mode === "month" ? monthRange(range.month) : range;
  const txs = useTransactionsInRange(from, to);
  const accountsRaw = useAccounts();
  const accounts = useMemo(() => accountsRaw ?? [], [accountsRaw]);
  const cats = useCategoryMap();
  const tags = useTagMap();

  const visible = useMemo(() => {
    const lk = { categories: cats, accounts: new Map(accounts.map((a) => [a.id, a])), tags };
    return sortTransactions(filterTransactions(txs ?? [], criteria, lk), sort);
  }, [txs, criteria, sort, cats, accounts, tags]);

  const shown = visible.slice(0, limit);
  const byDate = sort === "date_desc" || sort === "date_asc";
  const groups = useMemo(() => {
    if (!byDate) return [["", shown] as const];
    const m = new Map<string, Transaction[]>();
    for (const t of shown) m.set(t.occurredDate, [...(m.get(t.occurredDate) ?? []), t]);
    return [...m.entries()];
  }, [shown, byDate]);

  const summary = useMemo(() => summarizePeriod(visible, from, to), [visible, from, to]);
  const filtersOn = activeFilterCount(criteria) + (range.mode === "custom" ? 1 : 0);

  // 捲到底部時載入下一批
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es[0]?.isIntersecting && setLimit((l) => l + PAGE), { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [shown.length, visible.length]);

  function resetPaging() {
    setLimit(PAGE);
  }

  function exitSelect() {
    setSelecting(false);
    setPicked(new Set());
  }

  async function doDelete(ids: string[]) {
    try {
      await deleteTransactions(db, ids);
      setDetail(null);
      exitSelect();
      toast({
        message: `已刪除 ${ids.length} 筆交易`,
        action: { label: "復原", onClick: () => void restoreTransactions(db, ids) },
      });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "刪除失敗", tone: "error" });
    }
  }

  async function doDuplicate(t: Transaction) {
    try {
      await duplicateTransaction(db, t.id);
      setDetail(null);
      toast({ message: "已複製為今天的新交易" });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "複製失敗", tone: "error" });
    }
  }

  const [y, m] = (range.mode === "month" ? range.month : from).split("-").map(Number);

  return (
    <div className={selecting ? "pb-20" : ""}>
      <PageHeader
        title="記帳"
        action={
          range.mode === "month" ? (
            <div className="flex items-center gap-1">
              <button
                className="rounded-full p-2 hover:bg-surface-2"
                onClick={() => {
                  setRange({ mode: "month", month: shiftMonth(range.month, -1) });
                  resetPaging();
                }}
                aria-label="上個月"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="num w-20 text-center text-sm font-medium">
                {y}/{String(m).padStart(2, "0")}
              </span>
              <button
                className="rounded-full p-2 hover:bg-surface-2"
                onClick={() => {
                  setRange({ mode: "month", month: shiftMonth(range.month, 1) });
                  resetPaging();
                }}
                aria-label="下個月"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          ) : (
            <button
              onClick={() => {
                setRange({ mode: "month", month: monthRange(localDate()).from });
                resetPaging();
              }}
              className="flex h-8 items-center gap-1 rounded-full bg-surface px-3 text-xs"
              aria-label="清除自訂日期，回到月份檢視"
            >
              <span className="num">
                {from.replaceAll("-", "/")}–{to.replaceAll("-", "/")}
              </span>
              <X size={14} />
            </button>
          )
        }
      />

      <div className="flex items-center gap-4 px-1 pb-3 text-sm">
        <span className="text-muted">
          收入 <Money value={summary.income} tone="income" />
        </span>
        <span className="text-muted">
          支出 <Money value={summary.expense} className="text-ink" />
        </span>
        <span className="ml-auto flex items-center gap-2 text-xs text-muted">
          {visible.length} 筆
          <button
            onClick={() => (selecting ? exitSelect() : setSelecting(true))}
            disabled={!selecting && visible.length === 0}
            className="rounded-full bg-surface px-2.5 py-1 text-xs font-medium text-accent disabled:opacity-40"
          >
            {selecting ? "完成" : "選取"}
          </button>
        </span>
      </div>

      <div className="flex gap-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface px-3">
          <Search size={16} className="text-muted" />
          <input
            type="search"
            value={criteria.query}
            onChange={(e) => {
              setCriteria((c) => ({ ...c, query: e.target.value }));
              resetPaging();
            }}
            placeholder="搜尋名稱、備註、分類、帳戶、標籤"
            className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
          />
        </label>
        <button
          onClick={() => setFilterOpen(true)}
          className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${filtersOn ? "bg-ink text-bg" : "bg-surface"}`}
          aria-label={`篩選與排序${filtersOn ? `（${filtersOn} 個條件）` : ""}`}
        >
          <SlidersHorizontal size={17} />
          {filtersOn > 0 && (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white">
              {filtersOn}
            </span>
          )}
        </button>
      </div>

      <div className="no-scrollbar -mx-4 mt-3 flex items-center gap-2 overflow-x-auto px-4">
        {KINDS.map((f) => (
          <button
            key={f.key}
            onClick={() => {
              setCriteria((c) => ({ ...c, kind: f.key }));
              resetPaging();
            }}
            aria-pressed={criteria.kind === f.key}
            className={`h-8 shrink-0 rounded-full px-3.5 text-sm ${
              criteria.kind === f.key ? "bg-ink text-bg" : "bg-surface text-muted"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {selecting && (
        <div className="mt-2 flex items-center justify-between px-1 text-sm">
          <span className="text-muted">已選 {picked.size} 筆</span>
          <button
            className="text-accent"
            onClick={() =>
              setPicked(picked.size === visible.length ? new Set() : new Set(visible.map((t) => t.id)))
            }
          >
            {picked.size === visible.length && visible.length > 0 ? "取消全選" : `全選 ${visible.length} 筆`}
          </button>
        </div>
      )}

      <div className="mt-4 space-y-4">
        {txs && visible.length === 0 && (
          <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
            {criteria.query || criteria.kind !== "all" || filtersOn ? "沒有符合條件的交易。" : "這段期間還沒有記帳。"}
          </p>
        )}
        {groups.map(([date, list]) => (
          <section key={date || "all"}>
            {date && <h3 className="mb-1.5 px-1 text-xs font-medium text-muted">{formatDateLabel(date)}</h3>}
            <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
              {list.map((t) => (
                <TransactionRow
                  key={t.id}
                  tx={t}
                  categories={cats}
                  accounts={accounts}
                  showDate={!byDate}
                  selected={selecting ? picked.has(t.id) : undefined}
                  onClick={() => {
                    if (!selecting) return setDetail(t);
                    const next = new Set(picked);
                    if (next.has(t.id)) next.delete(t.id);
                    else next.add(t.id);
                    setPicked(next);
                  }}
                />
              ))}
            </ul>
          </section>
        ))}
        {shown.length < visible.length && (
          <div ref={sentinel} className="py-4 text-center text-xs text-muted">
            載入更多…
          </div>
        )}
      </div>

      {/* 批次操作列 */}
      {selecting && (
        <div
          className="fixed inset-x-0 z-40 px-4 md:left-56"
          style={{ bottom: "calc(var(--nav-h) + env(safe-area-inset-bottom) + 10px)" }}
        >
          <div className="mx-auto grid max-w-md grid-cols-2 gap-2 rounded-2xl bg-ink p-2 shadow-lg">
            <button
              disabled={picked.size === 0}
              onClick={() => setRecatOpen(true)}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl text-sm font-medium text-bg disabled:opacity-40"
            >
              <Tags size={16} />
              改分類
            </button>
            <button
              disabled={picked.size === 0}
              onClick={() => setConfirmDelete([...picked])}
              className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-danger text-sm font-semibold text-white disabled:opacity-40"
            >
              <Trash2 size={16} />
              刪除
            </button>
          </div>
        </div>
      )}

      <Sheet open={!!detail} onClose={() => setDetail(null)} title="交易明細">
        {detail && (
          <div>
            <div className="py-2 text-center">
              <div className="text-sm text-muted">{KIND_LABEL[detail.kind]}</div>
              <Money
                value={displayAmount(detail).amount}
                currency={detail.entries[0]?.currency}
                className="mt-1 block text-3xl font-semibold"
              />
            </div>
            <dl className="mt-3 divide-y divide-line rounded-xl bg-surface-2/50 text-sm">
              {[
                ["名稱", detail.title || "—"],
                ["分類", categoryLabel(detail, cats)],
                ["帳戶", txAccountNames(detail, accounts).join(" → ")],
                ["時間", `${detail.occurredDate} ${detail.occurredAt.slice(11, 16)}`],
                ["標籤", detail.tagIds.map((id) => tags.get(id)?.name).filter(Boolean).join("、") || "—"],
                ["備註", detail.note || "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 px-3 py-2.5">
                  <dt className="shrink-0 text-muted">{k}</dt>
                  <dd className="text-right break-all whitespace-pre-wrap">{v}</dd>
                </div>
              ))}
            </dl>
            <AttachmentStrip transactionId={detail.id} />
            {editableMode(detail) ? (
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  onClick={() => router.push(`/add?edit=${detail.id}`)}
                  className="flex h-11 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-white"
                >
                  <Pencil size={16} />
                  編輯
                </button>
                <button
                  onClick={() => void doDuplicate(detail)}
                  className="flex h-11 items-center justify-center gap-2 rounded-xl bg-surface-2 text-sm font-medium"
                >
                  <Copy size={16} />
                  複製到今天
                </button>
                <Link
                  href={`/add?copy=${detail.id}`}
                  className="col-span-2 flex h-9 items-center justify-center text-xs text-muted"
                >
                  複製並修改內容
                </Link>
              </div>
            ) : detail.investmentTradeId ? (
              <Link
                href={`/investments/asset?id=${investTrades?.find((t) => t.id === detail.investmentTradeId)?.assetId ?? ""}`}
                className="mt-4 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-white"
              >
                <TrendingUp size={16} />
                到投資頁修改或刪除
              </Link>
            ) : (
              <p className="mt-4 text-center text-xs text-muted">這類交易請從對應的功能頁面修改。</p>
            )}
            {detail.kind === "expense" && !detail.investmentTradeId && (
              <button
                onClick={() => {
                  setRefundOf(detail);
                  setDetail(null);
                }}
                className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-surface-2 text-sm font-medium"
              >
                <Undo2 size={16} />
                退款
              </button>
            )}
            {detail.kind === "expense" && !detail.investmentTradeId && (
              <button
                onClick={() => {
                  setConvertOf(detail);
                  setDetail(null);
                }}
                className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-surface-2 text-sm font-medium"
              >
                <TrendingUp size={16} />
                其實是買股票：轉成投資買入
              </button>
            )}
            {!detail.investmentTradeId && (
              <button
                onClick={() => setConfirmDelete([detail.id])}
                className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-danger/10 text-sm font-semibold text-danger"
              >
                <Trash2 size={16} />
                刪除交易
              </button>
            )}
          </div>
        )}
      </Sheet>

      <RefundSheet original={refundOf} onClose={() => setRefundOf(null)} />
      <TradeSheet
        open={!!convertOf}
        onClose={() => setConvertOf(null)}
        title="轉成投資買入"
        mode="buy"
        lockMode
        prefill={
          convertOf
            ? {
                amount: displayAmount(convertOf).amount.toFixed(),
                date: convertOf.occurredDate,
                cashAccountId: convertOf.entries.find((e) => e.role === "account")?.accountId ?? null,
                note: convertOf.note,
              }
            : undefined
        }
        submitLabel="轉成買入"
        onSubmit={async (input) => {
          if (convertOf) await convertExpenseToBuy(db, convertOf.id, input);
        }}
      />

      <ConfirmSheet
        open={!!confirmDelete}
        title={confirmDelete && confirmDelete.length > 1 ? `刪除 ${confirmDelete.length} 筆交易？` : "刪除這筆交易？"}
        message="帳戶餘額與統計會一起更新。刪除後幾秒內可以復原。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => confirmDelete && void doDelete(confirmDelete)}
      />

      <RecategorizeSheet
        open={recatOpen}
        onClose={() => setRecatOpen(false)}
        onPick={async (categoryId) => {
          try {
            const r = await batchSetCategory(db, [...picked], categoryId);
            setRecatOpen(false);
            exitSelect();
            toast({
              message: `已修改 ${r.updated} 筆${r.skipped ? `，略過 ${r.skipped} 筆（轉帳、投資或收支種類不同）` : ""}`,
            });
          } catch (e) {
            toast({ message: e instanceof Error ? e.message : "修改失敗", tone: "error" });
          }
        }}
      />

      <FilterSheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        range={range}
        criteria={criteria}
        sort={sort}
        currencies={[...new Set(accounts.map((a) => a.currency))]}
        onApply={(r, c, s) => {
          setRange(r);
          setCriteria(c);
          setSort(s);
          resetPaging();
          setFilterOpen(false);
        }}
      />
    </div>
  );
}

function categoryLabel(t: Transaction, cats: Map<string, Category>) {
  const c = txCategory(t, cats);
  if (!c) return "—";
  const parent = c.parentId ? cats.get(c.parentId) : undefined;
  return parent ? `${parent.name}／${c.name}` : c.name;
}

function RecategorizeSheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (categoryId: string) => void;
}) {
  const categories = useCategories() ?? [];
  const [kind, setKind] = useState<CategoryKind>("expense");
  return (
    <Sheet open={open} onClose={onClose} title="批次改分類">
      <p className="mb-3 text-xs text-muted">只會修改收支種類相符的交易；轉帳、投資交易會略過。</p>
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
        {(["expense", "income"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`h-8 rounded-lg text-sm ${kind === k ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
          >
            {k === "expense" ? "支出分類" : "收入分類"}
          </button>
        ))}
      </div>
      <CategoryPicker categories={categories} kind={kind} selected={[]} onToggle={onPick} />
    </Sheet>
  );
}

function FilterSheet({
  open,
  onClose,
  range,
  criteria,
  sort,
  currencies,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  range: Range;
  criteria: TransactionCriteria;
  sort: SortKey;
  currencies: string[];
  onApply: (r: Range, c: TransactionCriteria, s: SortKey) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="篩選與排序">
      {/* 每次開啟時以目前條件初始化草稿 */}
      {open && (
        <FilterBody
          range={range}
          criteria={criteria}
          sort={sort}
          currencies={currencies}
          onApply={onApply}
        />
      )}
    </Sheet>
  );
}

function FilterBody({
  range,
  criteria,
  sort,
  currencies,
  onApply,
}: {
  range: Range;
  criteria: TransactionCriteria;
  sort: SortKey;
  currencies: string[];
  onApply: (r: Range, c: TransactionCriteria, s: SortKey) => void;
}) {
  const categories = useCategories() ?? [];
  const accounts = (useAccounts() ?? []).filter((a) => !a.isArchived || criteria.accountIds.includes(a.id));
  const current = range.mode === "month" ? monthRange(range.month) : range;
  const [custom, setCustom] = useState(range.mode === "custom");
  const [from, setFrom] = useState(current.from);
  const [to, setTo] = useState(current.to);
  const [c, setC] = useState(criteria);
  const [s, setS] = useState(sort);
  const [catKind, setCatKind] = useState<CategoryKind>("expense");
  const [error, setError] = useState<string | null>(null);
  const toggle = (key: "categoryIds" | "accountIds" | "currencies", id: string) =>
    setC((x) => ({ ...x, [key]: x[key].includes(id) ? x[key].filter((v) => v !== id) : [...x[key], id] }));

  function apply() {
    if (custom && (!from || !to)) return setError("請選擇開始與結束日期");
    if (custom && from > to) return setError("開始日期不能晚於結束日期");
    if (c.minAmount && c.maxAmount && Number(c.minAmount) > Number(c.maxAmount))
      return setError("最低金額不能大於最高金額");
    const r: Range = custom ? { mode: "custom", from, to } : range.mode === "month" ? range : { mode: "month", month: monthRange(localDate()).from };
    onApply(r, c, s);
  }

  return (
    <div className="space-y-5 text-sm">
      <section>
        <h3 className="mb-2 font-medium">排序</h3>
        <div className="flex flex-wrap gap-1.5">
          {SORTS.map((o) => (
            <Pill key={o.key} on={s === o.key} onClick={() => setS(o.key)}>
              {o.label}
            </Pill>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2 flex items-center justify-between font-medium">
          日期區間
          <label className="flex items-center gap-2 text-xs font-normal text-muted">
            自訂
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
          </label>
        </h3>
        {custom ? (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full min-w-0 rounded-xl bg-surface-2 px-2" aria-label="開始日期" />
            <span className="text-muted">至</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-full min-w-0 rounded-xl bg-surface-2 px-2" aria-label="結束日期" />
          </div>
        ) : (
          <p className="text-xs text-muted">依月份檢視（在列表上方切換月份）</p>
        )}
      </section>

      <section>
        <h3 className="mb-2 font-medium">金額區間</h3>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <input
            inputMode="decimal"
            value={c.minAmount}
            onChange={(e) => setC((x) => ({ ...x, minAmount: e.target.value.replace(/[^\d.]/g, "") }))}
            placeholder="最低"
            className="num h-10 w-full min-w-0 rounded-xl bg-surface-2 px-3 outline-none"
            aria-label="最低金額"
          />
          <span className="text-muted">至</span>
          <input
            inputMode="decimal"
            value={c.maxAmount}
            onChange={(e) => setC((x) => ({ ...x, maxAmount: e.target.value.replace(/[^\d.]/g, "") }))}
            placeholder="最高"
            className="num h-10 w-full min-w-0 rounded-xl bg-surface-2 px-3 outline-none"
            aria-label="最高金額"
          />
        </div>
      </section>

      <section>
        <h3 className="mb-2 font-medium">帳戶</h3>
        <div className="flex flex-wrap gap-1.5">
          {accounts.map((a) => (
            <Pill key={a.id} on={c.accountIds.includes(a.id)} onClick={() => toggle("accountIds", a.id)}>
              {a.name}
            </Pill>
          ))}
        </div>
      </section>

      {currencies.length > 1 && (
        <section>
          <h3 className="mb-2 font-medium">幣別</h3>
          <div className="flex flex-wrap gap-1.5">
            {currencies.map((cur) => (
              <Pill key={cur} on={c.currencies.includes(cur)} onClick={() => toggle("currencies", cur)}>
                {cur}
              </Pill>
            ))}
          </div>
        </section>
      )}

      <section>
        <h3 className="mb-2 font-medium">標籤</h3>
        <TagChips value={c.tagIds} onChange={(tagIds) => setC((x) => ({ ...x, tagIds }))} allowCreate={false} />
      </section>

      <section>
        <h3 className="mb-2 flex items-center justify-between font-medium">
          分類
          <span className="grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-0.5 text-xs font-normal">
            {(["expense", "income"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setCatKind(k)}
                className={`h-6 rounded-md px-2 ${catKind === k ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
              >
                {k === "expense" ? "支出" : "收入"}
              </button>
            ))}
          </span>
        </h3>
        <CategoryPicker
          categories={categories}
          kind={catKind}
          selected={c.categoryIds}
          onToggle={(id) => toggle("categoryIds", id)}
        />
        <p className="mt-1.5 text-xs text-muted">選父分類時包含其所有子分類。</p>
      </section>

      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-danger">{error}</p>}

      <div className="pb-safe sticky bottom-0 -mx-4 grid grid-cols-[1fr_2fr] gap-2 bg-surface px-4 pt-2">
        <button
          onClick={() => {
            setC({ ...EMPTY_CRITERIA, query: c.query, kind: c.kind });
            setCustom(false);
            setS("date_desc");
            setError(null);
          }}
          className="h-11 rounded-xl bg-surface-2 font-medium"
        >
          清除條件
        </button>
        <button onClick={apply} className="h-11 rounded-xl bg-accent font-semibold text-white">
          套用
        </button>
      </div>
    </div>
  );
}

function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-8 rounded-full px-3 text-sm ${on ? "bg-ink text-bg" : "bg-surface-2 text-muted"}`}
    >
      {children}
    </button>
  );
}
