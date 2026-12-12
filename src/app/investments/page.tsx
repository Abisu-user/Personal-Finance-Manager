import { PageHeader } from "@/components/layout/app-shell";

export const metadata = { title: "投資" };

export default function InvestmentsPage() {
  return (
    <div>
      <PageHeader title="投資" />
      <div className="rounded-2xl bg-surface px-4 py-8 text-sm leading-relaxed text-muted">
        <p className="font-medium text-ink">投資管理會在 Phase 5 加入。</p>
        <p className="mt-2">
          平均成本、已實現與未實現損益的計算核心已完成並通過測試；股票、ETF、債券、基金與外幣的操作介面會接在這個核心上。
        </p>
      </div>
    </div>
  );
}
