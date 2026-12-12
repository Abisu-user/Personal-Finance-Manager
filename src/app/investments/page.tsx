"use client";

import Link from "next/link";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/layout/app-shell";
import { PortfolioTrend, QuoteStatusBar } from "@/components/charts/trends";
import { AssetSheet } from "@/components/investments/asset-sheet";
import { formatPct } from "@/components/investments/format";
import { Money } from "@/components/ui/money";
import { usePortfolio } from "@/hooks/use-finance-data";

export default function InvestmentsPage() {
  const router = useRouter();
  const p = usePortfolio();
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const held = (p?.positions ?? []).filter((x) => x.error || (x.holding && x.holding.quantity.gt(0)));
  const closed = (p?.positions ?? []).filter((x) => !x.error && x.holding && x.holding.quantity.isZero());
  // 持股中最新的價格日期（顯示「收盤價・日期」）
  const latest = held.reduce<{ date: string; source: string } | null>(
    (m, x) => (x.price && (!m || x.price.date > m.date) ? { date: x.price.date, source: x.price.source } : m),
    null,
  );

  return (
    <div>
      <PageHeader
        title="投資"
        action={
          <button onClick={() => setAdding(true)} className="flex h-9 items-center gap-1 rounded-full bg-accent px-3 text-sm font-medium text-white">
            <Plus size={16} />
            新增
          </button>
        }
      />

      {p && (
        <section className="rounded-2xl bg-surface p-4" aria-label="投資總覽">
          <div className="text-sm text-muted">投資總市值</div>
          <Money value={p.marketValue} className="mt-1 block text-3xl font-semibold" />
          <div className="mt-1 text-sm">
            <span className="text-muted">總報酬 </span>
            <Money value={p.totalReturn} tone="pnl" signed />
            <span className={`ml-1 num ${p.totalReturn.isNegative() ? "text-loss" : "text-gain"}`}>（{formatPct(p.returnRate)}）</span>
          </div>
          <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 border-t border-line pt-3 text-sm min-[380px]:grid-cols-2">
            {[
              ["持有成本", p.costBasis, "plain"],
              ["累計投入", p.totalInvested, "plain"],
              ["未實現損益", p.unrealizedPnl, "pnl"],
              ["已實現損益", p.realizedPnl, "pnl"],
              ["股息收入", p.incomeReceived, "plain"],
            ].map(([label, v, tone]) => (
              <div key={label as string} className="flex justify-between gap-2">
                <dt className="text-muted">{label as string}</dt>
                <dd>
                  <Money value={v as never} tone={tone as "plain" | "pnl"} signed={tone === "pnl"} />
                </dd>
              </div>
            ))}
          </dl>
          {p.unpriced.length > 0 && (
            <p className="mt-3 text-xs text-muted">
              {p.unpriced.map((a) => a.symbol).join("、")} 尚無價格，暫以成本計入市值。可按「更新價格」，或點進去手動輸入。
            </p>
          )}
        </section>
      )}

      {held.length > 0 && <QuoteStatusBar latest={latest} />}
      <PortfolioTrend />

      <h2 className="mt-5 mb-2 px-1 text-sm font-semibold">持股</h2>
      {p && held.length === 0 && (
        <div className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
          還沒有持股。按右上角「新增」加入股票或 ETF，再記錄買入。
          <div className="mt-1 text-xs">原本就有的持股，買入時選「不影響帳戶」即可補記。</div>
        </div>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {held.map((x) => (
          <li key={x.asset.id}>
            <Link href={`/investments/asset?id=${x.asset.id}`} className="flex items-center gap-3 px-4 py-3" aria-label={`${x.asset.symbol} ${x.asset.name}`}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">
                  <span className="font-semibold">{x.asset.symbol}</span> {x.asset.name}
                </div>
                <div className="num text-xs text-muted">
                  {x.error ? <span className="text-danger">{x.error}</span> : `${x.holding!.quantity.toFixed()} 股・均價 ${x.holding!.averageCost.toFixed(2)}`}
                </div>
              </div>
              <div className="shrink-0 text-right">
                {x.marketValue ? (
                  <>
                    <Money value={x.marketValue} className="block text-sm font-medium" />
                    <span className={`num text-xs ${x.unrealizedPnl!.isNegative() ? "text-loss" : "text-gain"}`}>{formatPct(x.returnRate)}</span>
                  </>
                ) : (
                  x.holding && (
                    <>
                      <Money value={x.holding.costBasis} className="block text-sm font-medium" />
                      <span className="text-xs text-muted">尚無價格</span>
                    </>
                  )
                )}
              </div>
              <ChevronRight size={16} className="shrink-0 text-muted" />
            </Link>
          </li>
        ))}
      </ul>

      {closed.length > 0 && (
        <div className="mt-4">
          <button onClick={() => setShowClosed((v) => !v)} className="px-1 text-xs text-muted">
            {showClosed ? "隱藏" : "顯示"}已出清與未持有（{closed.length}）
          </button>
          {showClosed && (
            <ul className="mt-2 divide-y divide-line overflow-hidden rounded-2xl bg-surface">
              {closed.map((x) => (
                <li key={x.asset.id}>
                  <Link href={`/investments/asset?id=${x.asset.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                    <span className="truncate">
                      <span className="font-semibold">{x.asset.symbol}</span> {x.asset.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted">
                      已實現 <Money value={x.holding!.realizedPnl} tone="pnl" signed />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <AssetSheet open={adding} onClose={() => setAdding(false)} onCreated={(a) => router.push(`/investments/asset?id=${a.id}`)} />
    </div>
  );
}
