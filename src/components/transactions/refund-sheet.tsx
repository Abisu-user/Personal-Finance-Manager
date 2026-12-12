"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { Money } from "@/components/ui/money";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { createRefund } from "@/lib/db/repository";
import type { Transaction } from "@/lib/domain/types";
import { refundableAmount } from "@/lib/finance/ledger";
import { dec, isValidDecimal } from "@/lib/money/decimal";
import { localDate, localTime } from "@/lib/utils/time";

/** 對支出交易退款：沖銷原分類的支出，退回原帳戶（信用卡則減少欠款），不算收入 */
export function RefundSheet({ original, onClose }: { original: Transaction | null; onClose: () => void }) {
  return (
    <Sheet open={!!original} onClose={onClose} title="退款">
      {original && <RefundBody key={original.id} original={original} onDone={onClose} />}
    </Sheet>
  );
}

function RefundBody({ original, onDone }: { original: Transaction; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const refunds = useLiveQuery(() => db.transactions.filter((t) => t.refundOfId === original.id).toArray(), [db, original.id]);
  const currency = original.entries[0]?.currency ?? "TWD";
  const remaining = refunds ? refundableAmount(original, refunds) : null;
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(localDate());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (busy || !remaining) return;
    const a = amount.trim() || remaining.toFixed();
    if (!isValidDecimal(a) || !dec(a).gt(0)) return setError("請輸入退款金額");
    setBusy(true);
    setError(null);
    try {
      await createRefund(db, original.id, { amount: a, date, time: localTime(), note: note.trim() });
      toast({ message: "已記錄退款" });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "退款失敗");
      setBusy(false);
    }
  }

  if (!remaining) return <div className="h-24" aria-busy="true" />;
  if (remaining.isZero()) return <p className="py-6 text-center text-sm text-muted">這筆支出已經全額退款。</p>;

  return (
    <div className="space-y-3 text-sm">
      <div className="flex justify-between rounded-xl bg-surface-2/50 px-3 py-2.5">
        <span className="text-muted">可退款金額</span>
        <Money value={remaining} currency={currency} />
      </div>
      <input
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
        placeholder={`退款金額（空白＝全額 ${remaining.toFixed()}）`}
        aria-label="退款金額"
        className="num h-11 w-full rounded-xl bg-surface-2 px-3 outline-none placeholder:text-muted"
      />
      <label className="flex items-center justify-between gap-3">
        <span className="text-muted">退款日期</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="min-w-0 rounded-xl bg-surface-2 px-3 py-2" />
      </label>
      <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="備註（選填）"
        className="h-11 w-full rounded-xl bg-surface-2 px-3 outline-none placeholder:text-muted" />
      <p className="text-xs text-muted">退款會減少原分類的支出並退回原帳戶；信用卡消費的退款會減少卡片欠款。退款不算收入。</p>
      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-danger">{error}</p>}
      <button onClick={() => void save()} disabled={busy} className="h-11 w-full rounded-xl bg-accent font-semibold text-white disabled:opacity-50">
        確認退款
      </button>
    </div>
  );
}
