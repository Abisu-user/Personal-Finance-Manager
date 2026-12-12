"use client";

import { CategoryIcon } from "@/components/ui/category-icon";
import type { Category, CategoryKind } from "@/lib/domain/types";

/**
 * 分類選擇清單（父分類＋子分類）。單選或多選。
 * 只列出未隱藏、未封存的分類（selected 中的分類一律顯示）。
 */
export function CategoryPicker({
  categories,
  kind,
  selected,
  onToggle,
  exclude = [],
}: {
  categories: Category[];
  kind: CategoryKind;
  selected: string[];
  onToggle: (id: string) => void;
  exclude?: string[];
}) {
  const visible = (c: Category) =>
    c.kind === kind && !exclude.includes(c.id) && ((!c.isHidden && !c.isArchived) || selected.includes(c.id));
  const tops = categories.filter((c) => !c.parentId && visible(c));
  if (tops.length === 0) return <p className="py-4 text-center text-sm text-muted">沒有可選的分類</p>;
  return (
    <ul className="space-y-2">
      {tops.map((p) => {
        const kids = categories.filter((c) => c.parentId === p.id && visible(c));
        const on = selected.includes(p.id);
        return (
          <li key={p.id}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(p.id)}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm ${on ? "bg-accent-soft font-semibold" : "bg-surface-2/60"}`}
            >
              <CategoryIcon name={p.icon} color={p.color} size={28} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {kids.length > 0 && <span className="text-xs text-muted">{kids.length} 個子分類</span>}
            </button>
            {kids.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5 pl-11">
                {kids.map((k) => {
                  const kon = selected.includes(k.id);
                  return (
                    <button
                      key={k.id}
                      type="button"
                      aria-pressed={kon}
                      onClick={() => onToggle(k.id)}
                      className={`h-7 rounded-full px-3 text-xs ${kon ? "bg-ink text-bg" : "bg-surface-2 text-muted"}`}
                    >
                      {k.name}
                    </button>
                  );
                })}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
