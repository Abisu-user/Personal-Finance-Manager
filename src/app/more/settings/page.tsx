"use client";

import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { useAccounts, useCategories } from "@/hooks/use-finance-data";
import { updateSettings } from "@/lib/db/repository";
import type { BrokerFeeSettings, ThemePreference } from "@/lib/domain/types";
import { brokerOrDefault } from "@/lib/finance/tw-fees";
import { dec, isValidDecimal, toStr } from "@/lib/money/decimal";

function Segment<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T | undefined;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="grid gap-1 rounded-xl bg-surface-2 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`h-8 rounded-lg text-sm ${value === o.value ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function SettingsPage() {
  const { db, settings } = useApp();
  const accounts = useAccounts() ?? [];
  const categories = (useCategories() ?? []).filter((c) => !c.isArchived && !c.isHidden);
  const catLabel = (id: string | null) => {
    const c = categories.find((x) => x.id === id);
    const p = c?.parentId ? categories.find((x) => x.id === c.parentId) : undefined;
    return p ? `${p.name}／${c!.name}` : (c?.name ?? "");
  };
  return (
    <div>
      <PageHeader title="外觀與記帳設定" />
      <section className="space-y-4 rounded-2xl bg-surface p-4">
        <div>
          <div className="mb-2 text-sm">外觀</div>
          <Segment<ThemePreference>
            value={settings?.theme}
            onChange={(theme) => void updateSettings(db, { theme })}
            options={[
              { value: "light", label: "淺色" },
              { value: "dark", label: "深色" },
              { value: "system", label: "跟隨系統" },
            ]}
          />
        </div>
        <div>
          <div className="mb-2 text-sm">投資漲跌顏色</div>
          <Segment<"red" | "green">
            value={settings?.gainColor}
            onChange={(gainColor) => void updateSettings(db, { gainColor })}
            options={[
              { value: "red", label: "紅漲綠跌" },
              { value: "green", label: "綠漲紅跌" },
            ]}
          />
        </div>
        <label className="block">
          <div className="mb-2 text-sm">預設帳戶</div>
          <select
            value={settings?.defaultAccountId ?? ""}
            onChange={(e) => void updateSettings(db, { defaultAccountId: e.target.value || null })}
            className="h-10 w-full rounded-xl bg-surface-2 px-3 text-sm"
          >
            <option value="">使用上次的帳戶</option>
            {accounts.filter((a) => !a.isArchived).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {(["expense", "income"] as const).map((k) => {
          const key = k === "expense" ? "defaultExpenseCategoryId" : "defaultIncomeCategoryId";
          return (
            <label key={k} className="block">
              <div className="mb-2 text-sm">預設{k === "expense" ? "支出" : "收入"}分類</div>
              <select
                value={settings?.[key] ?? ""}
                onChange={(e) => void updateSettings(db, { [key]: e.target.value || null })}
                className="h-10 w-full rounded-xl bg-surface-2 px-3 text-sm"
              >
                <option value="">使用上次的分類</option>
                {categories
                  .filter((c) => c.kind === k)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {catLabel(c.id)}
                    </option>
                  ))}
              </select>
            </label>
          );
        })}
      </section>
      <BrokerSection />
      <p className="mt-3 px-1 text-xs text-muted">主要貨幣：新台幣（TWD）　時區：Asia/Taipei</p>
    </div>
  );
}

/** 台股券商手續費：買賣時自動帶入，每筆仍可修改。只存在這台裝置。 */
function BrokerSection() {
  const { db, settings } = useApp();
  const b = brokerOrDefault(settings?.broker);
  const save = (patch: Partial<BrokerFeeSettings>) => void updateSettings(db, { broker: { ...b, ...patch } });
  // 折扣以「幾折」輸入：2.8 折 = 0.28；10 折＝無折扣
  const discountZhe = dec(b.discount).times(10).toFixed();
  return (
    <section className="mt-4 space-y-3 rounded-2xl bg-surface p-4" aria-label="券商手續費">
      <div>
        <div className="text-sm">台股券商手續費</div>
        <p className="mt-0.5 text-xs text-muted">手續費＝成交金額 × 0.1425% × 折扣。買賣時自動帶入，每筆仍可修改。設定只存在這台裝置。</p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <NumField label="折扣（幾折）" value={discountZhe} onCommit={(v) => {
          const z = dec(v);
          if (z.gt(0) && z.lte(10)) save({ discount: toStr(z.div(10)) });
        }} />
        <NumField label="整股最低" value={b.minFee} onCommit={(v) => save({ minFee: toStr(dec(v)) })} />
        <NumField label="零股最低" value={b.oddLotMinFee} onCommit={(v) => save({ oddLotMinFee: toStr(dec(v)) })} />
      </div>
    </section>
  );
}

function NumField({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <input
        key={value}
        inputMode="decimal"
        defaultValue={value}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (isValidDecimal(v) && v !== value) onCommit(v);
          else e.target.value = value;
        }}
        className="num h-10 w-full min-w-0 rounded-xl bg-surface-2 px-3 text-sm"
        aria-label={label}
      />
    </label>
  );
}
