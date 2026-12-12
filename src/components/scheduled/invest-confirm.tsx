"use client";

import { useApp } from "@/components/providers/app-provider";
import { TradeSheet } from "@/components/investments/trade-sheet";
import { confirmInvestmentOccurrence, type PendingOccurrence } from "@/lib/db/scheduled";

/** 定期定額到期確認：填入實際成交股數、價格與手續費後記錄買入 */
export function InvestConfirmSheet({ item, onClose, onDone }: { item: PendingOccurrence | null; onClose: () => void; onDone?: () => void }) {
  const { db } = useApp();
  return (
    <TradeSheet
      open={!!item}
      onClose={onClose}
      title={item ? `確認定期定額：${item.rule.title}` : ""}
      assetId={item?.rule.assetId ?? undefined}
      mode="buy"
      lockMode
      prefill={item ? { amount: item.rule.amount, date: item.date, cashAccountId: item.rule.accountId, note: item.rule.note, lockDate: true } : undefined}
      submitLabel="確認買入"
      onSubmit={async (input) => {
        if (!item) return;
        await confirmInvestmentOccurrence(db, item.rule.id, item.date, {
          tradeDate: input.tradeDate,
          quantity: input.quantity,
          price: input.price,
          fee: input.fee,
          tax: input.tax,
          cashAccountId: input.cashAccountId,
          note: input.note,
        });
        onDone?.();
      }}
    />
  );
}
