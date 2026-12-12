"use client";

import { Check } from "lucide-react";
import type { Account, Category, Transaction } from "@/lib/domain/types";
import { CategoryIcon } from "@/components/ui/category-icon";
import { Money } from "@/components/ui/money";
import { displayAmount } from "@/lib/finance/ledger";
import { formatDateLabel } from "@/lib/utils/time";

export const KIND_LABEL: Record<Transaction["kind"], string> = {
  income: "收入",
  expense: "支出",
  transfer: "轉帳",
  balance_adjustment: "餘額調整",
  card_payment: "信用卡繳款",
  refund: "退款",
  investment_buy: "買入",
  investment_sell: "賣出",
  dividend: "股息",
  fx_exchange: "換匯",
};

export function txCategory(t: Transaction, categories: Map<string, Category>) {
  const e = t.entries.find((x) => x.role !== "account" && x.categoryId);
  return e?.categoryId ? categories.get(e.categoryId) : undefined;
}

export function txAccountNames(t: Transaction, accounts: Account[]) {
  const ids = [...new Set(t.entries.filter((e) => e.role === "account").map((e) => e.accountId))];
  return ids.map((id) => accounts.find((a) => a.id === id)?.name ?? "已刪除帳戶");
}

export function TransactionRow({
  tx,
  categories,
  accounts,
  showDate,
  onClick,
  selected,
}: {
  tx: Transaction;
  categories: Map<string, Category>;
  accounts: Account[];
  showDate?: boolean;
  onClick?: () => void;
  /** 批次選取模式：undefined 表示不在選取模式 */
  selected?: boolean;
}) {
  const cat = txCategory(tx, categories);
  const { amount, direction } = displayAmount(tx);
  const names = txAccountNames(tx, accounts);
  const isTransfer = tx.kind === "transfer" || tx.kind === "card_payment";
  const isTrade = tx.kind === "investment_buy" || tx.kind === "investment_sell";
  const currency = tx.entries.find((e) => e.role === "account")?.currency ?? "TWD";
  const title = tx.title || cat?.name || KIND_LABEL[tx.kind];

  const Body = (
    <>
      {selected !== undefined && (
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
            selected ? "border-accent bg-accent text-white" : "border-line"
          }`}
          aria-hidden
        >
          {selected && <Check size={13} strokeWidth={3} />}
        </span>
      )}
      <CategoryIcon
        name={isTransfer ? "transfer" : isTrade ? "trending-up" : (cat?.icon ?? "")}
        color={isTransfer ? undefined : isTrade ? "#2563eb" : cat?.color}
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        <div className="truncate text-xs text-muted">
          {showDate && `${formatDateLabel(tx.occurredDate)}　`}
          {isTransfer ? names.join(" → ") : names[0]}
          {tx.kind !== "income" && tx.kind !== "expense" && `　${KIND_LABEL[tx.kind]}`}
        </div>
      </div>
      <Money
        value={direction === "out" ? amount.neg() : amount}
        currency={currency}
        signed={direction === "in"}
        tone={direction === "in" ? "income" : "plain"}
        className={`text-sm font-medium ${direction === "neutral" ? "text-muted" : ""}`}
      />
    </>
  );

  return (
    <li>
      {onClick ? (
        <button
          onClick={onClick}
          aria-pressed={selected}
          className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2/60 ${selected ? "bg-accent-soft" : ""}`}
        >
          {Body}
        </button>
      ) : (
        <div className="flex items-center gap-3 px-4 py-3">{Body}</div>
      )}
    </li>
  );
}
