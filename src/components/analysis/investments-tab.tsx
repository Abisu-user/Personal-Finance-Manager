"use client";

import Link from "next/link";
import { useMemo } from "react";
import { PortfolioTrend } from "@/components/charts/trends";
import { ShareList, pct } from "@/components/charts/analysis-charts";
import { Money } from "@/components/ui/money";
import { useInvestmentAssets, useInvestmentTrades, usePortfolio } from "@/hooks/use-finance-data";
import { investmentAllocation, investmentByYear } from "@/lib/finance/analysis";
import { Card, Stat } from "./common";

export function InvestmentsTab() {
  const portfolio = usePortfolio();
  const assets = useInvestmentAssets();
  const trades = useInvestmentTrades();
  const years = useMemo(() => (assets && trades ? investmentByYear(assets, trades).reverse() : []), [assets, trades]);
  const alloc = useMemo(() => (portfolio ? investmentAllocation(portfolio.positions) : null), [portfolio]);

  if (!portfolio || !alloc) return <div className="h-40" />;
  const held = portfolio.positions
    .filter((p) => p.holding && (p.holding.quantity.gt(0) || !p.holding.realizedPnl.isZero() || !p.holding.incomeReceived.isZero()))
    .sort((a, b) => (b.returnRate?.toNumber() ?? -Infinity) - (a.returnRate?.toNumber() ?? -Infinity));

  if (!held.length && !years.length) {
    return (
      <Card title="投資分析">
        <p className="py-6 text-center text-sm text-muted">還沒有投資紀錄。可到「投資」新增持股與交易。</p>
      </Card>
    );
  }

  return (
    <div>
      <Card title="投資總覽">
        <div className="grid grid-cols-2 gap-x-3 gap-y-3">
          <Stat label="市值" value={portfolio.marketValue} />
          <Stat label="持有成本" value={portfolio.costBasis} />
          <Stat label="未實現損益" value={portfolio.unrealizedPnl} tone="pnl" signed />
          <Stat label="已實現損益" value={portfolio.realizedPnl} tone="pnl" signed />
          <Stat label="股息與利息（稅後）" value={portfolio.incomeReceived} tone="income" />
          <div>
            <div className="text-xs text-muted">總報酬率</div>
            <div className={`num text-base font-semibold ${portfolio.returnRate && portfolio.returnRate.isNegative() ? "text-loss" : "text-gain"}`}>
              {pct(portfolio.returnRate?.toNumber() ?? null, true)}
            </div>
            <div className="text-[11px] text-muted">
              總報酬 <Money value={portfolio.totalReturn} tone="pnl" signed />
            </div>
          </div>
        </div>
        {portfolio.unpriced.length > 0 && (
          <p className="mt-2 text-[11px] text-muted">沒有價格、以成本計：{portfolio.unpriced.map((a) => a.symbol).join("、")}</p>
        )}
      </Card>

      <PortfolioTrend />

      <Card title="個別資產報酬">
        <ul className="divide-y divide-line">
          {held.map((p) => (
            <li key={p.asset.id}>
              <Link href={`/investments/asset?id=${p.asset.id}`} className="flex items-center gap-3 py-2.5 text-sm" aria-label={`${p.asset.symbol} ${p.asset.name} 報酬率 ${pct(p.returnRate?.toNumber() ?? null, true)}`}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {p.asset.symbol} {p.asset.name}
                  </span>
                  <span className="block truncate text-[11px] text-muted">
                    市值 <Money value={p.marketValue ?? p.holding!.costBasis} />・已實現 <Money value={p.holding!.realizedPnl} tone="pnl" signed />
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className={`num block font-semibold ${p.returnRate?.isNegative() ? "text-loss" : p.returnRate ? "text-gain" : "text-muted"}`}>
                    {pct(p.returnRate?.toNumber() ?? null, true)}
                  </span>
                  {p.unrealizedPnl && <Money value={p.unrealizedPnl} tone="pnl" signed className="text-[11px]" />}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-muted">報酬率＝未實現損益 ÷ 持有成本。</p>
      </Card>

      <Card title="投資配置（依類別）">
        <ShareList items={alloc.byClass} label="投資依類別" empty="目前沒有持股。" />
      </Card>
      <Card title="幣別配置">
        <ShareList items={alloc.byCurrency} label="投資依幣別" empty="目前沒有持股。" />
      </Card>

      <Card title="每年投資收益">
        {years.length ? (
          <div className="overflow-x-auto">
            <table className="num w-full text-right text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 text-left font-normal">年度</th>
                  <th className="py-1 font-normal">投入</th>
                  <th className="py-1 font-normal">已實現</th>
                  <th className="py-1 font-normal">股息</th>
                  <th className="py-1 font-normal">利息</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {years.map((y) => (
                  <tr key={y.year}>
                    <td className="py-1.5 text-left">{y.year}</td>
                    <td><Money value={y.invested} /></td>
                    <td><Money value={y.realized} tone="pnl" signed /></td>
                    <td><Money value={y.dividends} /></td>
                    <td><Money value={y.interest} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted">沒有資料。</p>
        )}
        <p className="mt-2 text-[11px] text-muted">股息、利息為扣除手續費與稅後的實收金額；投入為當年買入成本（含手續費）。</p>
      </Card>
    </div>
  );
}
