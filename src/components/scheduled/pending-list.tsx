"use client";

import { useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { Money } from "@/components/ui/money";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { confirmOccurrence, skipOccurrence, type PendingOccurrence } from "@/lib/db/scheduled";
import { dec, isValidDecimal } from "@/lib/money/decimal";
import { formatDateLabel } from "@/lib/utils/time";
import { fieldClass } from "@/components/scheduled/fields";
import { InvestConfirmSheet } from "@/components/scheduled/invest-confirm";

/** 待確認的重複交易：每條規則只顯示最早的一筆，依序處理 */
export function PendingList({ items }: { items: PendingOccurrence[] }) {
  const [open, setOpen] = useState<PendingOccurrence | null>(null);
  if (!items.length) return null;
  return (
    <>
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface" aria-label="待確認的重複交易">
        {items.map((p) => (
          <li key={p.rule.id}>
            <button onClick={() => setOpen(p)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{p.rule.title || "重複交易"}</div>
                <div className="truncate text-xs text-muted">
                  {formatDateLabel(p.date)} 到期・待確認{p.count > 1 && `（共 ${p.count} 筆）`}
                </div>
              </div>
              <Money value={p.rule.amount} className="shrink-0 text-sm" />
            </button>
          </li>
        ))}
      </ul>
      <Sheet open={!!open} onClose={() => setOpen(null)} title="確認重複交易">
        {open && <ConfirmBody key={`${open.rule.id}:${open.date}`} item={open} onDone={() => setOpen(null)} />}
      </Sheet>
    </>
  );
}

function ConfirmBody({ item, onDone }: { item: PendingOccurrence; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const [amount, setAmount] = useState(item.rule.amount);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filling, setFilling] = useState(false);
  const invest = item.rule.kind === "investment_buy";

  async function act(kind: "confirm" | "skip") {
    if (busy) return;
    if (kind === "confirm" && (!isValidDecimal(amount) || !dec(amount).gt(0))) return setError("請輸入金額");
    setBusy(true);
    setError(null);
    try {
      if (kind === "confirm") await confirmOccurrence(db, item.rule.id, item.date, amount);
      else await skipOccurrence(db, item.rule.id, item.date);
      toast({ message: kind === "confirm" ? "已記帳" : "已略過這一次" });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="rounded-xl bg-surface-2/50 px-3 py-2.5">
        <div className="font-medium">{item.rule.title}</div>
        <div className="text-xs text-muted">{item.date} 到期{item.count > 1 && `・之後還有 ${item.count - 1} 筆待確認`}</div>
      </div>
      {invest ? (
        <p className="text-xs text-muted">每期投入 {item.rule.amount}。請填入這一期實際成交的股數與價格。</p>
      ) : (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">這一次的金額（可修改，例如電費）</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} className={`num ${fieldClass}`} aria-label="這一次的金額" />
        </label>
      )}
      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-danger">{error}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => void act("skip")} disabled={busy} className="h-11 rounded-xl bg-surface-2 disabled:opacity-50">
          略過這次
        </button>
        <button
          onClick={() => (invest ? setFilling(true) : void act("confirm"))}
          disabled={busy}
          className="h-11 rounded-xl bg-accent font-semibold text-white disabled:opacity-50"
        >
          {invest ? "填寫成交資料" : "確認記帳"}
        </button>
      </div>
      <InvestConfirmSheet item={filling ? item : null} onClose={() => setFilling(false)} onDone={onDone} />
    </div>
  );
}
