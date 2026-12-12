"use client";

import { useMemo } from "react";
import { NetWorthTrend } from "@/components/charts/trends";
import { ShareList } from "@/components/charts/analysis-charts";
import { useAccounts, useBalances, usePortfolio } from "@/hooks/use-finance-data";
import { assetAllocation, type AllocationGroup } from "@/lib/finance/analysis";
import type { ShareItem } from "@/lib/finance/analysis";
import { Card, Stat } from "./common";

const toShare = (groups: AllocationGroup[]): ShareItem[] =>
  groups.map((g) => ({
    id: g.key,
    name: g.label,
    amount: g.amount,
    share: g.share,
    count: 0,
    children: g.items.map((i) => ({ id: i.href, name: i.name, amount: i.amount, share: g.amount.gt(0) && i.amount.gt(0) ? i.amount.div(g.amount).toNumber() : 0, count: 0 })),
  }));

/** 子項目（帳戶、持股）的 id 是連結；分組本身不可點 */
const linkOf = (it: ShareItem) => (it.id.startsWith("/") ? it.id : undefined);

export function AssetsTab() {
  const accounts = useAccounts();
  const balances = useBalances();
  const portfolio = usePortfolio();
  const alloc = useMemo(
    () => (accounts && balances && portfolio ? assetAllocation(accounts, balances, portfolio.positions) : null),
    [accounts, balances, portfolio],
  );

  if (!alloc) return <div className="h-40" />;
  return (
    <div>
      <Card title="資產總覽">
        <div className="grid grid-cols-3 gap-2">
          <Stat label="總資產" value={alloc.totalAssets} />
          <Stat label="總負債" value={alloc.totalLiabilities} />
          <Stat label="淨資產" value={alloc.netWorth} signed />
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          投資以最新價格計算市值，沒有價格的持股以成本計。不計入淨資產的帳戶不列入。
          {alloc.excluded.length > 0 && `外幣帳戶（${alloc.excluded.map((a) => a.name).join("、")}）尚無匯率，暫不計入。`}
        </p>
      </Card>

      <NetWorthTrend />

      <Card title="資產配置">
        <ShareList items={toShare(alloc.assets)} label="資產配置" hrefFor={linkOf} empty="目前沒有資產。" />
        <p className="mt-2 text-[11px] text-muted">點右側箭頭可展開各帳戶與持股。</p>
      </Card>

      <Card title="負債">
        <ShareList items={toShare(alloc.liabilities)} label="負債" hrefFor={linkOf} empty="目前沒有負債。" />
      </Card>
    </div>
  );
}
