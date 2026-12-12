"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { COLOR_CHOICES } from "@/components/ui/category-icon";
import { useTags } from "@/hooks/use-finance-data";
import { createTag } from "@/lib/db/repository";

/** 多選標籤；可直接輸入名稱新增標籤 */
export function TagChips({
  value,
  onChange,
  allowCreate = true,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  allowCreate?: boolean;
}) {
  const { db } = useApp();
  const tags = useTags() ?? [];
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const shown = tags.filter((t) => !t.isArchived || value.includes(t.id));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);

  async function add() {
    const nm = name.trim();
    if (!nm) return setAdding(false);
    try {
      const existing = tags.find((t) => t.name === nm && !t.isArchived);
      const tag = existing ?? (await createTag(db, { name: nm, color: COLOR_CHOICES[tags.length % COLOR_CHOICES.length] }));
      if (!value.includes(tag.id)) onChange([...value, tag.id]);
      setName("");
      setAdding(false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "新增失敗");
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {shown.map((t) => {
          const on = value.includes(t.id);
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(t.id)}
              className={`flex h-7 items-center gap-1.5 rounded-full px-3 text-xs ${on ? "bg-ink text-bg" : "bg-surface-2 text-muted"}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: t.color }} aria-hidden />
              {t.name}
            </button>
          );
        })}
        {allowCreate &&
          (adding ? (
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void add();
                }
                if (e.key === "Escape") setAdding(false);
              }}
              onBlur={() => void add()}
              placeholder="標籤名稱"
              maxLength={30}
              className="h-7 w-28 rounded-full bg-surface-2 px-3 text-xs outline-none"
              aria-label="新標籤名稱"
            />
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="flex h-7 items-center gap-1 rounded-full border border-dashed border-line px-3 text-xs text-muted"
            >
              <Plus size={12} />
              新增標籤
            </button>
          ))}
        {!allowCreate && shown.length === 0 && <span className="text-xs text-muted">還沒有標籤</span>}
      </div>
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
