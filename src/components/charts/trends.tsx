"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { RangeTabs, TrendChart } from "@/components/charts/trend-chart";
import { useHistoryInputs } from "@/hooks/use-finance-data";
import { loadHistory, refreshQuotes, useQuoteState } from "@/hooks/use-quotes";
import {
  downsample,
  eachDay,
  firstActivityDate,
  firstTradeDate,
  netWorthSeries,
  portfolioSeries,
  rangeStart,
  type Range,
} from "@/lib/finance/history";
import { SOURCE_LABEL } from "@/lib/market/quotes";
import { localDate } from "@/lib/utils/time";

const MAX_POINTS = 160;

function HistoryStatus() {
  const { history } = useQuoteState();
  if (!history) return null;
  if (history.running)
    return (
      <p className="mt-2 text-xs text-muted" role="status">
        正在下載歷史收盤價{history.total ? `（${history.done}/${history.total}）` : "…"}
      </p>
    );
  if (history.failed > 0) return <p className="mt-2 text-xs text-muted">部分歷史價格下載失敗，缺少的日子以前一個價格或成本計，下次開啟會再補。</p>;
  return null;
}

/** 投資頁：投資市值與投入成本走勢 */
export function PortfolioTrend() {
  const { db } = useApp();
  const data = useHistoryInputs();
  const [range, setRange] = useState<Range>("3M");
  const hasTrades = Boolean(data?.trades.some((t) => !t.deletedAt));

  useEffect(() => {
    if (hasTrades) void loadHistory(db);
  }, [db, hasTrades]);

  const points = useMemo(() => {
    if (!data) return [];
    const today = localDate();
    const first = firstTradeDate(data.trades);
    if (!first) return [];
    const days = eachDay(rangeStart(range, today, first), today);
    return downsample(portfolioSeries(data.assets, data.trades, data.quotes, days), MAX_POINTS).map((p) => ({
      date: p.date,
      value: p.marketValue.toNumber(),
      ref: p.costBasis.toNumber(),
    }));
  }, [data, range]);

  if (!hasTrades) return null;
  return (
    <section className="mt-3 rounded-2xl bg-surface p-4" aria-label="投資走勢">
      <RangeTabs value={range} onChange={setRange} />
      <div className="mt-3">
        <TrendChart points={points} label="投資市值" refLabel="持有成本" />
      </div>
      <p className="mt-2 text-[11px] text-muted">實線：市值；虛線：持有成本。沒有收盤價的日子沿用前一個價格。</p>
      <HistoryStatus />
    </section>
  );
}

/** 首頁：淨資產走勢（帳戶＋投資市值） */
export function NetWorthTrend() {
  const { db } = useApp();
  const data = useHistoryInputs();
  const [range, setRange] = useState<Range>("3M");
  const hasTrades = Boolean(data?.trades.some((t) => !t.deletedAt));

  useEffect(() => {
    if (hasTrades) void loadHistory(db);
  }, [db, hasTrades]);

  const points = useMemo(() => {
    if (!data) return [];
    const today = localDate();
    const first = firstActivityDate(data.accounts, data.txs, data.trades);
    if (!first) return [];
    const days = eachDay(rangeStart(range, today, first), today);
    const invest = portfolioSeries(data.assets, data.trades, data.quotes, days);
    return downsample(netWorthSeries(data.accounts, data.txs, invest), MAX_POINTS).map((p) => ({
      date: p.date,
      value: p.netWorth.toNumber(),
    }));
  }, [data, range]);

  if (points.length < 2) return null;
  return (
    <section className="mt-3 rounded-2xl bg-surface p-4" aria-label="淨資產走勢">
      <RangeTabs value={range} onChange={setRange} />
      <div className="mt-3">
        <TrendChart points={points} label="淨資產" tone="pnl" />
      </div>
      {hasTrades && <HistoryStatus />}
    </section>
  );
}

/** 投資頁：收盤價更新狀態與手動更新按鈕 */
export function QuoteStatusBar({ latest }: { latest: { date: string; source: string } | null }) {
  const { db } = useApp();
  const { running, lastReport } = useQuoteState();
  const failed = lastReport?.failed ?? [];
  return (
    <div className="mt-2 flex items-center justify-between gap-2 px-1 text-xs text-muted">
      <span className="min-w-0">
        {latest
          ? `${SOURCE_LABEL[latest.source] ?? "手動價格"}・${latest.date}`
          : "尚未取得收盤價"}
        {failed.length > 0 && !running && <span className="block text-danger">{failed.join("、")} 更新失敗，已保留最後的價格</span>}
      </span>
      <button
        onClick={() => void refreshQuotes(db, true)}
        disabled={running}
        className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-surface px-3 text-ink disabled:opacity-50"
      >
        <RefreshCw size={14} className={running ? "animate-spin" : ""} />
        {running ? "更新中" : "更新價格"}
      </button>
    </div>
  );
}
