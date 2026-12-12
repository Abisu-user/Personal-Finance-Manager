"use client";

import type { Account, Category, CategoryKind } from "@/lib/domain/types";

const input = "h-11 w-full min-w-0 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted";
export const fieldClass = input;

export function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}

export function AccountSelect({
  value,
  onChange,
  accounts,
  label,
  placeholder = "選擇帳戶",
}: {
  value: string;
  onChange: (v: string) => void;
  accounts: Account[];
  label: string;
  placeholder?: string;
}) {
  return (
    <Labeled label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={input} aria-label={label}>
        <option value="" disabled>
          {placeholder}
        </option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.currency !== "TWD" ? `（${a.currency}）` : ""}
          </option>
        ))}
      </select>
    </Labeled>
  );
}

/** 分類下拉：子分類顯示為「父 / 子」 */
export function CategorySelect({
  value,
  onChange,
  categories,
  kind,
  label = "分類",
}: {
  value: string;
  onChange: (v: string) => void;
  categories: Category[];
  kind: CategoryKind;
  label?: string;
}) {
  const usable = categories.filter((c) => c.kind === kind && ((!c.isHidden && !c.isArchived) || c.id === value));
  const tops = usable.filter((c) => !c.parentId);
  return (
    <Labeled label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={input} aria-label={label}>
        <option value="" disabled>
          選擇分類
        </option>
        {tops.map((p) => [
          <option key={p.id} value={p.id}>
            {p.name}
          </option>,
          ...usable
            .filter((c) => c.parentId === p.id)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {p.name} / {c.name}
              </option>
            )),
        ])}
      </select>
    </Labeled>
  );
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span>
        {label}
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
    </label>
  );
}
