"use client";

import Link from "next/link";
import { ChevronLeft, Pencil } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { AssetSheet } from "@/components/investments/asset-sheet";
import { formatPct } from "@/components/investments/format";
import { TradeSheet, type TradeMode } from "@/components/investments/trade-sheet";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { Money } from "@/components/ui/money";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useInvestmentTrades, usePortfolio } from "@/hooks/use-finance-data";
import { deleteAsset, deleteTrade, setManualPrice, updateAsset } from "@/lib/db/investments";
import type { InvestmentTrade } from "@/lib/domain/types";
import { buyTotal, incomeNet, sellProceeds, sortTrades } from "@/lib/finance/investments";
import { holdingLabel } from "@/lib/finance/tw-fees";
import { SOURCE_LABEL } from "@/lib/market/quotes";
import { dec } from "@/lib/money/decimal";
import { localDate } from "@/lib/utils/time";

export default function AssetPage() {
  return (
    <Suspense fallback={<div className="h-14" aria-busy="true" />}>
      <AssetDetail />
    </Suspense>
  );
}

const TYPE_LABEL: Record<string, string> = {
  buy: "買入",
  sell: "賣出",
  dividend: "股息",
  interest: "利息",
  split: "分割",
  stock_dividend: "配股",
  return_of_capital: "資本返還",
};

function tradeSummary(t: InvestmentTrade): { line: string; amount: ReturnType<typeof dec> | null; sign: 1 | -1 | 0 } {
  switch (t.type) {
    case "buy":
      return { line: `${t.quantity} 股 × ${t.price}`, amount: buyTotal(t), sign: -1 };
    case "sell":
      return { line: `${t.quantity} 股 × ${t.price}`, amount: sellProceeds(t), sign: 1 };
    case "dividend":
      return { line: dec(t.price).gt(0) ? `每股 ${t.price}・${t.quantity} 股` : "股息", amount: incomeNet(t), sign: 1 };
    case "split":
      return { line: `1 股變 ${dec(t.splitRatio).toFixed()} 股`, amount: null, sign: 0 };
    case "stock_dividend":
      return { line: `配發 ${t.quantity} 股`, amount: null, sign: 0 };
    default:
      return { line: "", amount: null, sign: 0 };
  }
}

function AssetDetail() {
  const id = useSearchParams().get("id") ?? "";
  const router = useRouter();
  const { db } = useApp();
  const toast = useToast();
  const portfolio = usePortfolio();
  const allTrades = useInvestmentTrades();
  const accounts = useAccounts() ?? [];
  const pos = portfolio?.positions.find((x) => x.asset.id === id);
  const trades = useMemo(() => sortTrades((allTrades ?? []).filter((t) => t.assetId === id)).reverse(), [allTrades, id]);

  const [tradeMode, setTradeMode] = useState<TradeMode | null>(null);
  const [editing, setEditing] = useState<InvestmentTrade | null>(null);
  const [selected, setSelected] = useState<InvestmentTrade | null>(null);
  const [confirmDel, setConfirmDel] = useState<InvestmentTrade | null>(null);
  const [pricing, setPricing] = useState(false);
  const [editAsset, setEditAsset] = useState(false);
  const [confirmAsset, setConfirmAsset] = useState(false);

  if (portfolio && !pos) {
    return (
      <div>
        <header className="flex h-14 items-center">
          <h1 className="text-lg font-semibold tracking-tight">找不到這檔股票</h1>
        </header>
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
          可能已被刪除，或連結不完整。
          <Link href="/investments" className="ml-1 text-accent">
            回投資
          </Link>
        </p>
      </div>
    );
  }
  if (!pos) return <div className="h-14" aria-busy="true" />;
  const { asset, holding, price } = pos;
  const holdingNow = holding && holding.quantity.gt(0);

  async function doDeleteTrade(t: InvestmentTrade) {
    try {
      await deleteTrade(db, t.id);
      toast({ message: "已刪除" });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "刪除失敗" });
    }
    setConfirmDel(null);
  }

  async function doRemoveAsset() {
    setConfirmAsset(false);
    try {
      if (trades.length > 0) {
        await updateAsset(db, asset.id, { isArchived: !asset.isArchived });
        toast({ message: asset.isArchived ? "已取消封存" : "已封存" });
      } else {
        await deleteAsset(db, asset.id);
        toast({ message: "已刪除" });
        router.push("/investments");
      }
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "操作失敗" });
    }
  }

  return (
    <div>
      <header className="flex h-14 items-center gap-2">
        <Link href="/investments" className="-ml-2 rounded-full p-2 text-muted" aria-label="回投資">
          <ChevronLeft size={20} />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">
          <span className="num">{asset.symbol}</span> {asset.name}
        </h1>
        <button onClick={() => setEditAsset(true)} className="rounded-full p-2 text-muted" aria-label="修改股票資料">
          <Pencil size={16} />
        </button>
      </header>

      <section className="rounded-2xl bg-surface p-4" aria-label="持有狀況">
        {pos.error && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">交易資料有誤：{pos.error}。請檢查並修改下方交易。</p>}
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="text-sm text-muted">市值</div>
            {pos.marketValue ? (
              <Money value={pos.marketValue} className="mt-1 block text-3xl font-semibold" />
            ) : (
              <div className="mt-1 text-sm text-muted">{holdingNow ? "尚無價格" : "目前未持有"}</div>
            )}
          </div>
          {pos.unrealizedPnl && holdingNow && (
            <div className="text-right text-sm">
              <Money value={pos.unrealizedPnl} tone="pnl" signed className="block" />
              <span className={`num text-xs ${pos.unrealizedPnl.isNegative() ? "text-loss" : "text-gain"}`}>{formatPct(pos.returnRate)}</span>
            </div>
          )}
        </div>
        {holding && (
          <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 border-t border-line pt-3 text-sm min-[380px]:grid-cols-2">
            <div className="flex justify-between gap-2">
              <dt className="text-muted">持股</dt>
              <dd className="num text-right">{holdingNow ? holdingLabel(holding.quantity) : "0"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">平均成本</dt>
              <dd className="num">{holding.averageCost.toFixed(2)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">持有成本</dt>
              <dd>
                <Money value={holding.costBasis} />
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">已實現</dt>
              <dd>
                <Money value={holding.realizedPnl} tone="pnl" signed />
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">股息收入</dt>
              <dd>
                <Money value={holding.incomeReceived} />
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">累計投入</dt>
              <dd>
                <Money value={holding.totalInvested} />
              </dd>
            </div>
          </dl>
        )}
        <button onClick={() => setPricing(true)} className="mt-3 flex w-full items-center justify-between rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
          <span className="text-muted">最新價格</span>
          <span>
            {price ? (
              <>
                <span className="num font-medium">{price.price.toFixed()}</span>
                <span className="ml-1 text-xs text-muted">{price.date}・{price.source === "manual" ? "手動" : (SOURCE_LABEL[price.source] ?? price.source)}</span>
              </>
            ) : (
              <span className="text-accent">輸入價格</span>
            )}
          </span>
        </button>
      </section>

      <div className="mt-3 grid grid-cols-4 gap-2">
        {(
          [
            ["buy", "買入"],
            ["sell", "賣出"],
            ["dividend", "股息"],
            ["corporate", "分割配股"],
          ] as const
        ).map(([m, l]) => (
          <button
            key={m}
            onClick={() => {
              setEditing(null);
              setTradeMode(m);
            }}
            disabled={asset.isArchived}
            className={`h-11 rounded-xl text-sm font-medium disabled:opacity-40 ${m === "buy" ? "bg-accent text-white" : "bg-surface"}`}
          >
            {l}
          </button>
        ))}
      </div>

      <h2 className="mt-5 mb-2 px-1 text-sm font-semibold">交易紀錄</h2>
      {trades.length === 0 ? (
        <div className="rounded-2xl bg-surface px-4 py-8 text-center text-sm text-muted">還沒有交易紀錄</div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
          {trades.map((t) => {
            const s = tradeSummary(t);
            return (
              <li key={t.id}>
                <button onClick={() => setSelected(t)} className="flex w-full items-center gap-3 px-4 py-3 text-left" aria-label={`${t.tradeDate} ${TYPE_LABEL[t.type]}`}>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">
                      {TYPE_LABEL[t.type]}
                      <span className="ml-2 text-xs text-muted">{t.tradeDate}</span>
                    </div>
                    <div className="num truncate text-xs text-muted">{s.line}</div>
                  </div>
                  {s.amount && (
                    <Money value={s.amount} className={`shrink-0 text-sm ${s.sign > 0 ? "text-income" : ""}`} />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <button onClick={() => setConfirmAsset(true)} className="mt-6 h-10 w-full rounded-xl text-sm text-muted">
        {trades.length > 0 ? (asset.isArchived ? "取消封存" : "封存這檔股票") : "刪除這檔股票"}
      </button>

      <Sheet open={!!selected} onClose={() => setSelected(null)} title="投資交易">
        {selected && (
          <div className="space-y-3">
            <dl className="divide-y divide-line rounded-xl bg-surface-2/50 text-sm">
              {[
                ["類型", TYPE_LABEL[selected.type]],
                ["日期", selected.tradeDate],
                ["內容", tradeSummary(selected).line],
                ...(selected.type === "buy" || selected.type === "sell" || selected.type === "dividend"
                  ? [
                      ["手續費", selected.fee],
                      ["稅費", selected.tax],
                      [selected.type === "buy" ? "總付款" : "實際入帳", tradeSummary(selected).amount?.toFixed() ?? "—"],
                      ["帳戶", accounts.find((a) => a.id === selected.cashAccountId)?.name ?? "不影響帳戶"],
                    ]
                  : []),
                ["備註", selected.note || "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 px-3 py-2.5">
                  <dt className="shrink-0 text-muted">{k}</dt>
                  <dd className="num text-right break-all">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => {
                  setEditing(selected);
                  setTradeMode("buy");
                  setSelected(null);
                }}
                className="h-11 rounded-xl bg-accent text-sm font-semibold text-white"
              >
                修改
              </button>
              <button
                onClick={() => {
                  setConfirmDel(selected);
                  setSelected(null);
                }}
                className="h-11 rounded-xl bg-danger/10 text-sm font-semibold text-danger"
              >
                刪除
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <TradeSheet
        open={!!tradeMode}
        onClose={() => {
          setTradeMode(null);
          setEditing(null);
        }}
        assetId={asset.id}
        mode={tradeMode ?? "buy"}
        editing={editing}
      />

      <PriceSheet open={pricing} onClose={() => setPricing(false)} current={price?.price.toFixed() ?? ""} onSave={async (v, d) => {
        await setManualPrice(db, asset.id, v, d);
        toast({ message: "已更新價格" });
      }} />

      <AssetSheet open={editAsset} editing={asset} onClose={() => setEditAsset(false)} />

      <ConfirmSheet
        open={!!confirmDel}
        title="刪除投資交易？"
        message="會一併刪除對應的帳戶金額變動，後面的持股與損益會重新計算。"
        confirmLabel="刪除"
        danger
        onConfirm={() => confirmDel && void doDeleteTrade(confirmDel)}
        onClose={() => setConfirmDel(null)}
      />
      <ConfirmSheet
        open={confirmAsset}
        title={trades.length > 0 ? (asset.isArchived ? "取消封存？" : "封存這檔股票？") : "刪除這檔股票？"}
        message={
          trades.length > 0
            ? asset.isArchived
              ? "取消封存後可以繼續記錄交易。"
              : "封存後不能再新增交易，交易紀錄與損益仍會保留。有交易紀錄的股票不能刪除。"
            : "這檔股票沒有任何交易紀錄，刪除後不會影響其他資料。"
        }
        confirmLabel={trades.length > 0 ? (asset.isArchived ? "取消封存" : "封存") : "刪除"}
        danger={trades.length === 0}
        onConfirm={() => void doRemoveAsset()}
        onClose={() => setConfirmAsset(false)}
      />
    </div>
  );
}

function PriceSheet({ open, onClose, current, onSave }: { open: boolean; onClose: () => void; current: string; onSave: (v: string, d: string) => Promise<void> }) {
  return (
    <Sheet open={open} onClose={onClose} title="更新價格">
      {open && <PriceForm current={current} onSave={onSave} onClose={onClose} />}
    </Sheet>
  );
}

function PriceForm({ current, onSave, onClose }: { current: string; onSave: (v: string, d: string) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState(current);
  const [d, setD] = useState(localDate());
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="價格">
          <input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))} className={`num ${fieldClass}`} aria-label="價格" />
        </Labeled>
        <Labeled label="日期">
          <input type="date" value={d} onChange={(e) => setD(e.target.value)} className={fieldClass} aria-label="價格日期" />
        </Labeled>
      </div>
      <p className="text-xs text-muted">收盤價每天收盤後會自動更新。這裡可以手動輸入（例如盤中價格），日期較新的價格優先使用。</p>
      {error && <p className="text-sm text-danger">{error}</p>}
      <button
        onClick={async () => {
          try {
            await onSave(v, d);
            onClose();
          } catch (e) {
            setError(e instanceof Error ? e.message : "儲存失敗");
          }
        }}
        className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white"
      >
        儲存
      </button>
    </div>
  );
}
