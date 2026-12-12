"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { TransactionForm } from "@/components/transactions/transaction-form";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useCategories, useInvestmentAssets } from "@/hooks/use-finance-data";
import type { Category } from "@/lib/domain/types";
import { TradeSheet } from "@/components/investments/trade-sheet";
import { saveTrade } from "@/lib/db/investments";
import { transactionToForm, type TransactionFormValues } from "@/lib/finance/form";
import { localDate, localTime } from "@/lib/utils/time";

type Loaded =
  | { state: "loading" }
  | { state: "new" }
  | { state: "edit" | "copy"; id: string; values: TransactionFormValues }
  | { state: "error"; message: string };

/**
 * 新增記帳。也處理：
 *   /add?edit=<id>  編輯既有交易
 *   /add?copy=<id>  以既有交易為範本新增（日期時間改為現在）
 *   /add?quick=1&amount=&category=&title=  iPhone 離線捷徑預先填好（使用者確認後儲存）
 */
export default function AddPage() {
  return (
    <Suspense fallback={<div className="h-14" aria-busy="true" />}>
      <AddFromQuery />
    </Suspense>
  );
}

function AddFromQuery() {
  const q = useSearchParams();
  const editId = q.get("edit");
  const copyId = q.get("copy");
  const payCard = q.get("pay");
  const payAmount = q.get("amount");
  // iPhone 離線捷徑：/add?quick=1&amount=120&category=午餐&title=便當（分類可為名稱、「父／子」、「收入：名稱」或 id）
  const quick = q.get("quick")
    ? { amount: q.get("amount") ?? "", category: q.get("category") ?? "", title: q.get("title") ?? "", type: q.get("type") ?? "" }
    : null;
  // 查詢字串改變（例如從編輯頁按底部「新增」）時重新掛載，表單回到初始狀態
  return (
    <AddScreen
      key={`${editId}|${copyId}|${payCard}|${q.toString()}`}
      editId={editId}
      copyId={copyId}
      payCard={payCard}
      payAmount={payAmount}
      quick={quick}
    />
  );
}

function AddScreen({
  editId,
  copyId,
  payCard,
  payAmount,
  quick,
}: {
  editId: string | null;
  copyId: string | null;
  payCard: string | null;
  payAmount: string | null;
  quick: QuickParams | null;
}) {
  const { db } = useApp();
  const router = useRouter();
  const toast = useToast();
  const accounts = useAccounts();
  const categories = useCategories();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });

  useEffect(() => {
    let alive = true;
    const id = editId ?? copyId;
    if (!id) {
      Promise.resolve().then(() => alive && setLoaded({ state: "new" }));
      return;
    }
    db.transactions.get(id).then((t) => {
      if (!alive) return;
      const values = t && !t.deletedAt ? transactionToForm(t) : null;
      if (!values) {
        setLoaded({ state: "error", message: t ? "這筆交易不能在這裡修改（投資相關交易請從投資頁面處理）。" : "找不到這筆交易。" });
        return;
      }
      if (editId) setLoaded({ state: "edit", id, values });
      else setLoaded({ state: "copy", id, values: { ...values, date: localDate(), time: localTime() } });
    });
    return () => {
      alive = false;
    };
  }, [db, editId, copyId]);

  if (!accounts || !categories || loaded.state === "loading") return <div className="h-14" aria-busy="true" />;

  if (loaded.state === "error") {
    return (
      <div className="flex min-h-[60dvh] flex-col justify-center text-sm">
        <p className="text-muted">{loaded.message}</p>
        <Link href="/transactions" className="mt-3 font-semibold text-accent">
          回到記帳列表
        </Link>
      </div>
    );
  }

  if (accounts.filter((a) => a.isActive && !a.isArchived).length === 0 && loaded.state !== "edit") {
    return (
      <div className="flex min-h-[60dvh] flex-col justify-center text-sm">
        <p className="text-muted">記帳前需要先建立至少一個帳戶。</p>
        <Link href="/more/accounts?new=1" className="mt-3 font-semibold text-accent">
          建立帳戶
        </Link>
      </div>
    );
  }

  const isEdit = loaded.state === "edit";
  return (
    <div className={isEdit || loaded.state === "copy" ? "" : "pt-3"}>
      {isEdit && <PageHeader title="編輯交易" />}
      {loaded.state === "copy" && <PageHeader title="複製交易" />}
      <TransactionForm
        key={loaded.state === "new" ? "new" : `${loaded.state}-${loaded.id}`}
        editId={isEdit ? loaded.id : undefined}
        initial={
          loaded.state === "new"
            ? payCard
              ? cardPaymentDefaults(payCard, payAmount)
              : quick
                ? quickDefaults(quick, categories)
                : undefined
            : loaded.values
        }
        onSaved={(addAnother) => {
          toast({ message: isEdit ? "已儲存修改" : "已記帳" });
          if (addAnother) return;
          if (isEdit || loaded.state === "copy") {
            if (window.history.length > 1) router.back();
            else router.push("/transactions");
          }
          else router.push("/");
        }}
        extraTab={
          isEdit
            ? undefined
            : {
                label: "投資交易",
                content: <InvestTab />,
              }
        }
      />
    </div>
  );
}

/** 從信用卡頁按「繳卡費」：轉帳模式，轉入帳戶＝信用卡，金額＝本期未繳 */
interface QuickParams {
  amount: string;
  category: string;
  title: string;
  type: string;
}

/** 捷徑帶入的值：找不到的分類留空（表單會用平常的預設分類，使用者可再改） */
function quickDefaults(p: QuickParams, categories: Category[]): TransactionFormValues {
  let name = p.category.trim();
  let kind: "income" | "expense" | null = p.type === "income" ? "income" : p.type === "expense" ? "expense" : null;
  if (/^收入[：:]/.test(name)) {
    kind = "income";
    name = name.slice(3);
  }
  const label = (c: Category) => {
    const parent = c.parentId ? categories.find((x) => x.id === c.parentId) : null;
    return parent ? `${parent.name}／${c.name}` : c.name;
  };
  const usable = categories.filter((c) => (c.kind === "income" || c.kind === "expense") && !c.isArchived && (!kind || c.kind === kind));
  const matches = name ? usable.filter((c) => c.id === name || c.name === name || label(c) === name) : [];
  const cat = matches.length === 1 ? matches[0] : null;
  const amount = p.amount.replace(/[,\s$＄]/g, "");
  return {
    mode: cat ? (cat.kind as "income" | "expense") : (kind ?? "expense"),
    amount: /^\d+(\.\d{1,2})?$/.test(amount) ? amount : "",
    accountId: "",
    toAccountId: "",
    amountIn: "",
    fee: "",
    categoryId: cat?.id ?? "",
    title: p.title.slice(0, 100),
    note: "",
    tagIds: [],
    date: localDate(),
    time: localTime(),
  };
}

function cardPaymentDefaults(cardId: string, amount: string | null): TransactionFormValues {
  return {
    mode: "transfer",
    amount: amount && /^\d+(\.\d+)?$/.test(amount) ? amount : "",
    accountId: "",
    toAccountId: cardId,
    amountIn: "",
    fee: "",
    categoryId: "",
    title: "信用卡繳款",
    note: "",
    tagIds: [],
    date: localDate(),
    time: localTime(),
  };
}

/** 記帳頁的「投資交易」：選股票後記錄買入、賣出、股息或分割配股 */
function InvestTab() {
  const router = useRouter();
  const { db } = useApp();
  const assets = (useInvestmentAssets() ?? []).filter((a) => !a.isArchived);
  const [open, setOpen] = useState(false);
  if (assets.length === 0)
    return (
      <div className="mt-6 rounded-2xl bg-surface px-4 py-8 text-center text-sm text-muted">
        還沒有股票。
        <Link href="/investments" className="ml-1 text-accent">
          到「投資」新增股票或 ETF
        </Link>
      </div>
    );
  return (
    <div className="mt-6 rounded-2xl bg-surface p-4 text-sm">
      <p className="text-muted">記錄股票或 ETF 的買入、賣出、股息與分割配股。買賣股票是資產轉換，不算收支。</p>
      <button onClick={() => setOpen(true)} className="mt-3 h-11 w-full rounded-xl bg-accent font-semibold text-white">
        記錄投資交易
      </button>
      <TradeSheet
        open={open}
        onClose={() => setOpen(false)}
        mode="buy"
        onSubmit={async (input) => {
          await saveTrade(db, input);
          router.push(`/investments/asset?id=${input.assetId}`);
        }}
      />
    </div>
  );
}
