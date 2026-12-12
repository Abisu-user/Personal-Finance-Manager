"use client";

import { useMemo, useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { Money } from "@/components/ui/money";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useInvestmentAssets, useInvestmentTrades } from "@/hooks/use-finance-data";
import { saveTrade, type TradeInput } from "@/lib/db/investments";
import type { InvestmentAsset, InvestmentTrade } from "@/lib/domain/types";
import { computeHolding, latestPrice } from "@/lib/finance/investments";
import { isLiability } from "@/lib/finance/ledger";
import { brokerOrDefault, lotLabel, twCommission, twSellTax } from "@/lib/finance/tw-fees";
import { Dec, ZERO, dec, isValidDecimal, toStr } from "@/lib/money/decimal";
import { localDate } from "@/lib/utils/time";

export type TradeMode = "buy" | "sell" | "dividend" | "corporate";

const MODE_LABEL: Record<TradeMode, string> = { buy: "買入", sell: "賣出", dividend: "股息", corporate: "分割／配股" };
const NO_ACCOUNT = "none";

const num = (s: string) => (isValidDecimal(s.trim()) && s.trim() !== "" ? dec(s.trim()) : null);
const clean = (v: string) => v.replace(/[^\d.]/g, "");

export interface TradeSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** 固定的股票；省略時由使用者選擇（例如把支出轉成買入） */
  assetId?: string;
  /** 初始類型；lockMode 時不能切換 */
  mode?: TradeMode;
  lockMode?: boolean;
  /** 修改既有交易 */
  editing?: InvestmentTrade | null;
  prefill?: { amount?: string; date?: string; cashAccountId?: string | null; note?: string; lockDate?: boolean };
  /** 自訂儲存方式（定期定額確認、支出轉換）；預設為新增／修改投資交易 */
  onSubmit?: (input: TradeInput) => Promise<void>;
  submitLabel?: string;
}

export function TradeSheet(props: TradeSheetProps) {
  const { open, onClose, title } = props;
  // 每次開啟重新建立表單狀態
  return (
    <Sheet open={open} onClose={onClose} title={title ?? (props.editing ? "修改投資交易" : "新增投資交易")}>
      {open && <TradeForm {...props} />}
    </Sheet>
  );
}

function initialMode(t: InvestmentTrade | null | undefined, fallback: TradeMode): TradeMode {
  if (!t) return fallback;
  if (t.type === "split" || t.type === "stock_dividend") return "corporate";
  return t.type as TradeMode;
}

function TradeForm({ assetId: fixedAssetId, mode: mode0 = "buy", lockMode, editing, prefill, onSubmit, submitLabel, onClose }: TradeSheetProps) {
  const { db, settings } = useApp();
  const toast = useToast();
  const assets = useInvestmentAssets() ?? [];
  const allTrades = useInvestmentTrades();
  const accounts = (useAccounts() ?? []).filter((a) => !a.isArchived && !isLiability(a));
  const broker = brokerOrDefault(settings?.broker);

  const [assetId, setAssetId] = useState(fixedAssetId ?? editing?.assetId ?? "");
  const asset: InvestmentAsset | undefined = assets.find((a) => a.id === assetId);
  const [mode, setMode] = useState<TradeMode>(initialMode(editing, mode0));
  const [inputBy, setInputBy] = useState<"shares" | "amount">(prefill?.amount && !editing ? "amount" : "shares");
  const [date, setDate] = useState(editing?.tradeDate ?? prefill?.date ?? localDate());
  const [quantity, setQuantity] = useState(editing && editing.type !== "split" ? editing.quantity : "");
  const [price, setPrice] = useState(editing && (editing.type === "buy" || editing.type === "sell") ? editing.price : "");
  const [amount, setAmount] = useState(prefill?.amount ?? "");
  const [fee, setFee] = useState<string | null>(editing ? editing.fee : null); // null＝自動計算
  const [tax, setTax] = useState<string | null>(editing ? editing.tax : null);
  const [perShare, setPerShare] = useState(editing?.type === "dividend" ? editing.price : "");
  const [holdQty, setHoldQty] = useState<string | null>(editing?.type === "dividend" ? editing.quantity : null);
  const [gross, setGross] = useState<string | null>(editing?.type === "dividend" ? editing.grossAmount : null);
  const [corpKind, setCorpKind] = useState<"split" | "stock_dividend">(editing?.type === "stock_dividend" ? "stock_dividend" : "split");
  const [ratioNew, setRatioNew] = useState(editing?.type === "split" && editing.splitRatio ? editing.splitRatio : "");
  const [ratioOld, setRatioOld] = useState("1");
  const defaultAccount =
    prefill?.cashAccountId ??
    (editing ? editing.cashAccountId : null) ??
    (editing ? null : (accounts.find((a) => a.type === "brokerage") ?? accounts.find((a) => a.id === settings?.lastUsedAccountId) ?? accounts[0])?.id ?? null);
  // null＝尚未手動選擇：使用預設帳戶（帳戶清單載入後才決定，避免一開始就落到「不影響帳戶」）
  const [cashChoice, setCashAccountId] = useState<string | null>(editing && !editing.cashAccountId ? NO_ACCOUNT : null);
  const cashAccountId = cashChoice ?? defaultAccount ?? NO_ACCOUNT;
  const [note, setNote] = useState(editing?.note ?? prefill?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 這一筆以外、指定日期（含）以前的持股，用於賣出上限、股息試算與損益預覽
  const before = useMemo(() => {
    const ts = (allTrades ?? []).filter((t) => t.assetId === assetId && t.id !== editing?.id && t.tradeDate <= date);
    try {
      return computeHolding(ts);
    } catch {
      return null;
    }
  }, [allTrades, assetId, editing?.id, date]);

  const refPrice = asset ? latestPrice(asset) : null;
  const p = num(price);
  let q = num(quantity);
  if (mode === "buy" && inputBy === "amount") {
    const a = num(amount);
    q = a && p && p.gt(0) ? a.div(p).floor() : null;
  }
  const tradeValue = q && p ? q.times(p) : ZERO;
  const autoFee = q && p ? twCommission(tradeValue, q, broker) : ZERO;
  const autoTax = mode === "sell" && asset ? twSellTax(tradeValue, asset.assetClass) : ZERO;
  const feeVal = fee === null ? autoFee : (num(fee) ?? ZERO);
  const taxVal = tax === null ? autoTax : (num(tax) ?? ZERO);

  // 股息
  const holdVal = holdQty === null ? (before?.quantity ?? ZERO) : (num(holdQty) ?? ZERO);
  const ps = num(perShare);
  const autoGross = ps ? ps.times(holdVal).floor() : ZERO;
  const grossVal = gross === null ? autoGross : (num(gross) ?? ZERO);
  // 二代健保補充保費：單筆股利 2 萬元以上 2.11%（可修改）
  const autoNhi = grossVal.gte(20000) ? grossVal.times("0.0211").floor() : ZERO;
  const divTax = tax === null ? autoNhi : (num(tax) ?? ZERO);
  const divFee = fee === null ? ZERO : (num(fee) ?? ZERO);

  const total: Dec | null =
    mode === "buy" ? tradeValue.plus(feeVal).plus(taxVal) : mode === "sell" ? tradeValue.minus(feeVal).minus(taxVal) : mode === "dividend" ? grossVal.minus(divTax).minus(divFee) : null;
  const realized =
    mode === "sell" && before && q && before.quantity.gt(0) && q.lte(before.quantity)
      ? tradeValue.minus(feeVal).minus(taxVal).minus(q.eq(before.quantity) ? before.costBasis : before.averageCost.times(q))
      : null;

  function buildInput(): TradeInput {
    if (!asset) throw new Error("請選擇股票");
    const cash = cashAccountId === NO_ACCOUNT ? null : cashAccountId;
    const common = { assetId: asset.id, tradeDate: date, note, cashAccountId: cash, tradeTime: editing?.tradeTime };
    if (mode === "buy" || mode === "sell") {
      if (!q || !q.gt(0)) throw new Error(inputBy === "amount" ? "投入金額不足一股" : "請輸入股數");
      if (!p || !p.gt(0)) throw new Error("請輸入成交價格");
      return { ...common, type: mode, quantity: toStr(q), price: toStr(p), fee: toStr(feeVal), tax: toStr(taxVal) };
    }
    if (mode === "dividend") {
      if (!grossVal.gt(0)) throw new Error("請輸入每股配息或配息總額");
      return { ...common, type: "dividend", quantity: toStr(holdVal), price: ps ? toStr(ps) : "0", grossAmount: toStr(grossVal), fee: toStr(divFee), tax: toStr(divTax) };
    }
    if (corpKind === "split") {
      const n = num(ratioNew), o = num(ratioOld);
      if (!n || !o || !n.gt(0) || !o.gt(0)) throw new Error("請輸入分割比例");
      return { ...common, type: "split", splitRatio: toStr(n.div(o)), cashAccountId: null };
    }
    return { ...common, type: "stock_dividend", quantity: quantity, cashAccountId: null };
  }

  async function submit() {
    if (busy) return;
    setError(null);
    let input: TradeInput;
    try {
      input = buildInput();
    } catch (e) {
      return setError(e instanceof Error ? e.message : "資料不完整");
    }
    setBusy(true);
    try {
      if (onSubmit) await onSubmit(input);
      else await saveTrade(db, input, editing?.id);
      toast({ message: editing ? "已更新投資交易" : `已記錄${MODE_LABEL[mode]}` });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "儲存失敗");
      setBusy(false);
    }
  }

  const modes: TradeMode[] = lockMode || editing ? [mode] : ["buy", "sell", "dividend", "corporate"];

  return (
    <div className="space-y-3">
      {modes.length > 1 && (
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface-2 p-1" role="tablist" aria-label="交易類型">
          {modes.map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => {
                setMode(m);
                setFee(null);
                setTax(null);
                setError(null);
              }}
              className={`h-8 rounded-lg text-xs ${mode === m ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
      )}

      {!fixedAssetId && !editing ? (
        <Labeled label="股票">
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className={fieldClass} aria-label="股票">
            <option value="" disabled>
              選擇股票
            </option>
            {assets.filter((a) => !a.isArchived).map((a) => (
              <option key={a.id} value={a.id}>
                {a.symbol} {a.name}
              </option>
            ))}
          </select>
        </Labeled>
      ) : (
        asset && (
          <div className="text-sm">
            <span className="font-semibold">{asset.symbol}</span> {asset.name}
            {before && <span className="ml-2 text-xs text-muted">持有 {before.quantity.toFixed()} 股</span>}
          </div>
        )
      )}

      <Labeled label={mode === "dividend" ? "發放日期" : "成交日期"}>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={prefill?.lockDate} className={fieldClass} aria-label="日期" />
      </Labeled>

      {(mode === "buy" || mode === "sell") && (
        <>
          {mode === "buy" && (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
              {(["shares", "amount"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setInputBy(m)}
                  aria-pressed={inputBy === m}
                  className={`h-8 rounded-lg text-xs ${inputBy === m ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
                >
                  {m === "shares" ? "輸入股數" : "輸入投入金額"}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            {inputBy === "amount" && mode === "buy" ? (
              <Labeled label="投入金額">
                <input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} placeholder="0" className={`num ${fieldClass}`} aria-label="投入金額" />
              </Labeled>
            ) : (
              <Labeled label="股數">
                <input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(clean(e.target.value))} placeholder="0" className={`num ${fieldClass}`} aria-label="股數" />
              </Labeled>
            )}
            <Labeled label="成交價格">
              <input
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(clean(e.target.value))}
                placeholder={refPrice ? refPrice.price.toFixed() : "0"}
                className={`num ${fieldClass}`}
                aria-label="成交價格"
              />
            </Labeled>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {q && q.gt(0) && <span>{inputBy === "amount" && mode === "buy" ? `可買 ${lotLabel(q)}` : lotLabel(q)}</span>}
            {refPrice && !price && (
              <button onClick={() => setPrice(refPrice.price.toFixed())} className="text-accent">
                帶入參考價 {refPrice.price.toFixed()}（{refPrice.date}）
              </button>
            )}
            {mode === "sell" && before && before.quantity.gt(0) && (
              <button onClick={() => setQuantity(before.quantity.toFixed())} className="text-accent">
                全部賣出（{before.quantity.toFixed()} 股）
              </button>
            )}
          </div>
          <p className="text-xs text-muted">
            手續費依券商折扣自動計算（{dec(broker.discount).times(10).toFixed()} 折），可到「更多 → 外觀與記帳設定」調整。
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Labeled label={fee === null ? "手續費（自動）" : "手續費"}>
              <input inputMode="decimal" value={fee ?? autoFee.toFixed()} onChange={(e) => setFee(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="手續費" />
            </Labeled>
            <Labeled label={mode === "sell" ? (tax === null ? "證交稅（自動）" : "證交稅") : "其他稅費"}>
              <input inputMode="decimal" value={tax ?? autoTax.toFixed()} onChange={(e) => setTax(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="稅費" />
            </Labeled>
          </div>
        </>
      )}

      {mode === "dividend" && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Labeled label="每股配息">
              <input inputMode="decimal" value={perShare} onChange={(e) => { setPerShare(clean(e.target.value)); setGross(null); }} placeholder="0" className={`num ${fieldClass}`} aria-label="每股配息" />
            </Labeled>
            <Labeled label="持有股數">
              <input inputMode="numeric" value={holdQty ?? holdVal.toFixed()} onChange={(e) => { setHoldQty(clean(e.target.value)); setGross(null); }} className={`num ${fieldClass}`} aria-label="持有股數" />
            </Labeled>
          </div>
          <Labeled label={gross === null ? "配息總額（自動）" : "配息總額"}>
            <input inputMode="decimal" value={gross ?? autoGross.toFixed()} onChange={(e) => setGross(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="配息總額" />
          </Labeled>
          <div className="grid grid-cols-2 gap-2">
            <Labeled label={tax === null ? "二代健保（自動）" : "稅費／二代健保"}>
              <input inputMode="decimal" value={tax ?? autoNhi.toFixed()} onChange={(e) => setTax(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="稅費" />
            </Labeled>
            <Labeled label="匯費／手續費">
              <input inputMode="decimal" value={fee ?? "0"} onChange={(e) => setFee(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="手續費" />
            </Labeled>
          </div>
        </>
      )}

      {mode === "corporate" && (
        <>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
            {(["split", "stock_dividend"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setCorpKind(k)}
                aria-pressed={corpKind === k}
                disabled={!!editing}
                className={`h-8 rounded-lg text-xs ${corpKind === k ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
              >
                {k === "split" ? "股票分割" : "配股（股票股利）"}
              </button>
            ))}
          </div>
          {corpKind === "split" ? (
            <div>
              <div className="flex items-center gap-2 text-sm">
                <span className="shrink-0">每</span>
                <input inputMode="decimal" value={ratioOld} onChange={(e) => setRatioOld(clean(e.target.value))} className={`num ${fieldClass}`} aria-label="原股數" />
                <span className="shrink-0">股變成</span>
                <input inputMode="decimal" value={ratioNew} onChange={(e) => setRatioNew(clean(e.target.value))} placeholder="4" className={`num ${fieldClass}`} aria-label="新股數" />
                <span className="shrink-0">股</span>
              </div>
              <p className="mt-1 text-xs text-muted">股數依比例調整，總成本不變、平均成本自動下降。反向分割（併股）請把新股數填得比原股數小。</p>
            </div>
          ) : (
            <Labeled label="配發股數">
              <input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(clean(e.target.value))} placeholder="0" className={`num ${fieldClass}`} aria-label="配發股數" />
            </Labeled>
          )}
        </>
      )}

      {mode !== "corporate" && (
        <Labeled label={mode === "buy" ? "付款帳戶" : "入帳帳戶"}>
          <select value={cashAccountId} onChange={(e) => setCashAccountId(e.target.value)} className={fieldClass} aria-label={mode === "buy" ? "付款帳戶" : "入帳帳戶"}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
            <option value={NO_ACCOUNT}>不影響帳戶（補記原有持股）</option>
          </select>
        </Labeled>
      )}

      <Labeled label="備註">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="選填" className={fieldClass} aria-label="備註" />
      </Labeled>

      {total && (
        <dl className="space-y-1 rounded-xl bg-surface-2/50 p-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">{mode === "buy" ? "總付款（含費用）" : "實際入帳"}</dt>
            <dd>
              <Money value={total} className="font-semibold" />
            </dd>
          </div>
          {realized && (
            <div className="flex justify-between">
              <dt className="text-muted">預估已實現損益</dt>
              <dd>
                <Money value={realized} tone="pnl" signed />
              </dd>
            </div>
          )}
          {mode === "buy" && <p className="text-xs text-muted">買股票是資產轉換，不算支出；手續費計入持有成本。</p>}
        </dl>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}
      <button onClick={() => void submit()} disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
        {submitLabel ?? (editing ? "儲存修改" : `記錄${MODE_LABEL[mode]}`)}
      </button>
    </div>
  );
}
