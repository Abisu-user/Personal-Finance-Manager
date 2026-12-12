"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { useApp } from "@/components/providers/app-provider";
import { fieldClass } from "@/components/scheduled/fields";
import { InvestConfirmSheet } from "@/components/scheduled/invest-confirm";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useRecurringRules } from "@/hooks/use-finance-data";
import { confirmOccurrence, pendingOccurrences, skipOccurrence, type PendingOccurrence } from "@/lib/db/scheduled";
import { dec, isValidDecimal } from "@/lib/money/decimal";
import { formatDateLabel, localDate } from "@/lib/utils/time";

/** 「稍後」只在這次開啟 App 期間有效（sessionStorage），下次打開會再提醒 */
const LATER_KEY = "pfm-due-later";
const itemKey = (p: PendingOccurrence) => `${p.rule.id}:${p.date}`;

function readLater(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(LATER_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

/**
 * 到期確認彈窗：需要確認的重複交易到期後，打開 App（任何頁面）就自動跳出。
 * 確認或略過後這一期不再出現；下一期到期時才會再跳出。
 */
export function DuePrompt() {
  const path = usePathname();
  const rules = useRecurringRules();
  const [today, setToday] = useState(localDate);
  const [later, setLater] = useState<string[]>(() => (typeof window === "undefined" ? [] : readLater()));

  // 回到前景時重新取得日期（跨日後會出現新到期的項目）
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setToday(localDate());
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const items = useMemo(
    () => pendingOccurrences(rules ?? [], today).filter((p) => !later.includes(itemKey(p))),
    [rules, today, later],
  );
  // 重複交易頁本身已列出待確認，不重複跳出
  const open = items.length > 0 && path !== "/more/recurring";

  function postpone() {
    const next = [...new Set([...later, ...items.map(itemKey)])];
    sessionStorage.setItem(LATER_KEY, JSON.stringify(next));
    setLater(next);
  }

  return (
    <Sheet open={open} onClose={postpone} title="今天要記帳嗎？">
      <div className="space-y-3">
        <p className="text-xs text-muted">以下重複交易已到期。確認或略過後，這一期就不再提醒，下一期到期時才會再問你。</p>
        <ul className="space-y-2">
          {items.map((p) => (
            <DueItem key={itemKey(p)} item={p} />
          ))}
        </ul>
        <button onClick={postpone} className="h-11 w-full rounded-xl bg-surface-2 text-sm font-medium">
          稍後（下次打開 App 再提醒）
        </button>
      </div>
    </Sheet>
  );
}

function DueItem({ item }: { item: PendingOccurrence }) {
  const { db } = useApp();
  const toast = useToast();
  const [amount, setAmount] = useState(item.rule.amount);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const name = item.rule.title || "重複交易";
  const invest = item.rule.kind === "investment_buy";

  async function act(kind: "confirm" | "skip") {
    if (busy) return;
    if (kind === "confirm" && (!isValidDecimal(amount) || !dec(amount).gt(0))) return setError("請輸入金額");
    setBusy(true);
    setError(null);
    try {
      if (kind === "confirm") await confirmOccurrence(db, item.rule.id, item.date, amount);
      else await skipOccurrence(db, item.rule.id, item.date);
      toast({ message: kind === "confirm" ? `已記帳：${name}` : `已略過：${name}` });
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl bg-surface-2/50 p-3" aria-label={`${name} 到期確認`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-medium">{name}</span>
        <span className="shrink-0 text-xs text-muted">
          {formatDateLabel(item.date)} 到期{item.count > 1 && `・還有 ${item.count - 1} 筆`}
        </span>
      </div>
      <div className="mt-2 flex gap-2">
        {invest ? (
          <span className="num flex h-11 min-w-0 flex-1 items-center text-sm text-muted">定期定額 {item.rule.amount}</span>
        ) : (
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
            className={`num ${fieldClass}`}
            aria-label={`${name} 金額`}
          />
        )}
        <button onClick={() => void act("skip")} disabled={busy} className="h-11 shrink-0 rounded-xl bg-surface-2 px-3 text-sm disabled:opacity-50">
          略過
        </button>
        <button
          onClick={() => (invest ? setFilling(true) : void act("confirm"))}
          disabled={busy}
          className="h-11 shrink-0 rounded-xl bg-accent px-3 text-sm font-semibold text-white disabled:opacity-50"
        >
          {invest ? "填成交" : "記帳"}
        </button>
      </div>
      <InvestConfirmSheet item={filling ? item : null} onClose={() => setFilling(false)} />
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </li>
  );
}
