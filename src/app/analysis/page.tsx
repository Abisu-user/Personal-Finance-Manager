"use client";

import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AssetsTab } from "@/components/analysis/assets-tab";
import { CashflowTab } from "@/components/analysis/cashflow-tab";
import { InvestmentsTab } from "@/components/analysis/investments-tab";
import { ReportsTab } from "@/components/analysis/reports-tab";

const TABS = [
  ["cashflow", "收支"],
  ["assets", "資產"],
  ["investments", "投資"],
  ["reports", "報表"],
] as const;
type Tab = (typeof TABS)[number][0];

function tabFromUrl(): Tab {
  const t = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
  return TABS.some(([k]) => k === t) ? (t as Tab) : "cashflow";
}

export default function AnalysisPage() {
  const [tab, setTab] = useState<Tab>(() => tabFromUrl());
  const select = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, "", t === "cashflow" ? "/analysis" : `/analysis?tab=${t}`);
  };
  return (
    <div>
      <PageHeader title="財務分析" />
      <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface p-1" role="tablist" aria-label="分析類別">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`tab-${k}`}
            aria-selected={tab === k}
            aria-controls={`panel-${k}`}
            onClick={() => select(k)}
            className={`h-9 rounded-lg text-sm ${tab === k ? "bg-accent font-semibold text-white" : "text-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "cashflow" && <CashflowTab />}
        {tab === "assets" && <AssetsTab />}
        {tab === "investments" && <InvestmentsTab />}
        {tab === "reports" && <ReportsTab />}
      </div>
    </div>
  );
}
