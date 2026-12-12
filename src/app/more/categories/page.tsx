"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { CategoryPicker } from "@/components/categories/category-picker";
import { AppearancePicker } from "@/components/ui/appearance-picker";
import { CategoryIcon } from "@/components/ui/category-icon";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAllTransactions, useCategories } from "@/hooks/use-finance-data";
import {
  createCategory,
  deleteCategory,
  reassignCategory,
  reorderCategories,
  updateCategory,
} from "@/lib/db/repository";
import type { Category, CategoryKind } from "@/lib/domain/types";
import { categoryUsage } from "@/lib/finance/query";

type Editing = { mode: "new"; parentId: string | null } | { mode: "edit"; id: string } | null;

export default function CategoriesPage() {
  const { db } = useApp();
  const toast = useToast();
  const categories = useCategories();
  const txs = useAllTransactions();
  const usage = useMemo(() => categoryUsage(txs ?? []), [txs]);
  const [kind, setKind] = useState<CategoryKind>("expense");
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);

  const all = useMemo(() => (categories ?? []).filter((c) => c.kind === kind), [categories, kind]);
  const visible = (c: Category) => showArchived || !c.isArchived;
  const sorted = (list: Category[]) => [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  const tops = sorted(all.filter((c) => !c.parentId));
  const childrenOf = (id: string) => sorted(all.filter((c) => c.parentId === id));

  async function move(list: Category[], index: number, delta: number) {
    const j = index + delta;
    if (j < 0 || j >= list.length) return;
    const ids = list.map((c) => c.id);
    [ids[index], ids[j]] = [ids[j], ids[index]];
    try {
      await reorderCategories(db, ids);
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "排序失敗", tone: "error" });
    }
  }

  const row = (c: Category, list: Category[], i: number, child = false) => (
    <li key={c.id} className={`flex items-center gap-2 py-2 pr-2 ${child ? "pl-12" : "pl-4"} ${c.isArchived ? "opacity-50" : ""}`}>
      <button onClick={() => setEditing({ mode: "edit", id: c.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <CategoryIcon name={c.icon} color={c.color} size={child ? 26 : 32} />
        <div className="min-w-0">
          <div className="truncate text-sm">{c.name}</div>
          <div className="text-xs text-muted">
            {usage.get(c.id) ?? 0} 筆
            {c.isHidden && "・已隱藏"}
            {c.isArchived && "・已封存"}
            {c.systemKey && "・系統"}
          </div>
        </div>
      </button>
      <div className="flex shrink-0">
        <button onClick={() => void move(list, i, -1)} disabled={i === 0} className="rounded-full p-2 text-muted disabled:opacity-25" aria-label={`${c.name} 上移`}>
          <ArrowUp size={16} />
        </button>
        <button onClick={() => void move(list, i, 1)} disabled={i === list.length - 1} className="rounded-full p-2 text-muted disabled:opacity-25" aria-label={`${c.name} 下移`}>
          <ArrowDown size={16} />
        </button>
      </div>
    </li>
  );

  const topList = tops.filter(visible);
  return (
    <div>
      <PageHeader
        title="分類管理"
        action={
          <button
            onClick={() => setEditing({ mode: "new", parentId: null })}
            className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white"
          >
            <Plus size={16} />
            新增
          </button>
        }
      />
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-surface p-1">
        {(["expense", "income"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            aria-pressed={kind === k}
            className={`h-9 rounded-lg text-sm ${kind === k ? "bg-ink font-semibold text-bg" : "text-muted"}`}
          >
            {k === "expense" ? "支出分類" : "收入分類"}
          </button>
        ))}
      </div>

      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {topList.map((c, i) => {
          const kids = childrenOf(c.id).filter(visible);
          return (
            <li key={c.id}>
              <ul>
                {row(c, topList, i)}
                {kids.map((k, j) => row(k, kids, j, true))}
              </ul>
            </li>
          );
        })}
      </ul>
      {all.some((c) => c.isArchived) && (
        <button onClick={() => setShowArchived((x) => !x)} className="mt-3 px-1 text-sm text-muted">
          {showArchived ? "隱藏已封存分類" : "顯示已封存分類"}
        </button>
      )}
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        點分類可修改名稱、圖示、顏色、建立子分類。已有交易的分類不能直接刪除，可以「重新指定」到其他分類或封存；隱藏的分類不會出現在記帳畫面，但歷史交易與統計仍保留。
      </p>

      <Sheet
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.mode === "new" ? (editing.parentId ? "新增子分類" : "新增分類") : "編輯分類"}
      >
        {editing && (
          <CategoryEditor
            key={editing.mode === "edit" ? editing.id : `new-${editing.parentId}`}
            kind={kind}
            editing={editing}
            categories={categories ?? []}
            usage={usage}
            onDone={() => setEditing(null)}
            onAddChild={(parentId) => setEditing({ mode: "new", parentId })}
          />
        )}
      </Sheet>
    </div>
  );
}

function CategoryEditor({
  kind,
  editing,
  categories,
  usage,
  onDone,
  onAddChild,
}: {
  kind: CategoryKind;
  editing: NonNullable<Editing>;
  categories: Category[];
  usage: Map<string, number>;
  onDone: () => void;
  onAddChild: (parentId: string) => void;
}) {
  const { db } = useApp();
  const toast = useToast();
  const cur = editing.mode === "edit" ? categories.find((c) => c.id === editing.id) : undefined;
  const parentDefault = editing.mode === "new" ? editing.parentId : (cur?.parentId ?? null);
  const parentOfNew = parentDefault ? categories.find((c) => c.id === parentDefault) : undefined;
  const [name, setName] = useState(cur?.name ?? "");
  const [icon, setIcon] = useState(cur?.icon ?? parentOfNew?.icon ?? "circle-ellipsis");
  const [color, setColor] = useState(cur?.color ?? parentOfNew?.color ?? "#64748b");
  const [parentId, setParentId] = useState<string | null>(parentDefault);
  const [hidden, setHidden] = useState(cur?.isHidden ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reassign, setReassign] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const k = cur?.kind ?? kind;
  const hasChildren = cur ? categories.some((c) => c.parentId === cur.id && !c.isArchived) : false;
  const used = cur ? (usage.get(cur.id) ?? 0) : 0;
  const parentChoices = categories.filter((c) => c.kind === k && !c.parentId && !c.isArchived && c.id !== cur?.id);

  async function run(fn: () => Promise<unknown>, ok: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast({ message: ok });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
    } finally {
      setBusy(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (cur)
      void run(() => updateCategory(db, cur.id, { name, icon, color, parentId, isHidden: hidden }), "已儲存分類");
    else void run(() => createCategory(db, { kind: k, name, parentId, icon, color }), `已新增「${name.trim()}」`);
  }

  if (reassign && cur) {
    return (
      <div>
        <p className="mb-3 text-sm text-muted">
          把「{cur.name}」的 {used} 筆交易移到哪個分類？完成後「{cur.name}」會被封存，交易不會失去分類。
        </p>
        <CategoryPicker
          categories={categories}
          kind={k}
          selected={[]}
          exclude={[cur.id]}
          onToggle={(toId) => {
            const target = categories.find((c) => c.id === toId);
            void run(() => reassignCategory(db, cur.id, toId), `已將 ${used} 筆交易移到「${target?.name}」`);
          }}
        />
        {error && <p className="mt-3 text-sm text-danger">{error}</p>}
        <button onClick={() => setReassign(false)} className="mt-4 h-11 w-full rounded-xl bg-surface-2 text-sm">
          返回
        </button>
      </div>
    );
  }

  return (
    <>
    <form onSubmit={save} className="space-y-4">
      <div className="flex items-center gap-3">
        <CategoryIcon name={icon} color={color} size={44} />
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="分類名稱"
          maxLength={20}
          autoFocus={!cur}
          className="h-11 min-w-0 flex-1 rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
          aria-label="分類名稱"
        />
      </div>

      <label className="flex items-center justify-between gap-3 text-sm">
        <span>父分類</span>
        <select
          value={parentId ?? ""}
          onChange={(e) => setParentId(e.target.value || null)}
          disabled={hasChildren}
          className="h-10 max-w-[60%] rounded-xl bg-surface-2 px-3 text-sm disabled:opacity-50"
        >
          <option value="">無（頂層分類）</option>
          {parentChoices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {hasChildren && <p className="-mt-2 text-xs text-muted">已有子分類，不能再成為子分類。</p>}

      <AppearancePicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />

      {cur && (
        <label className="flex items-center justify-between text-sm">
          <span>
            在記帳畫面隱藏
            <span className="block text-xs text-muted">歷史交易與統計不受影響</span>
          </span>
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="h-5 w-5 accent-[var(--accent)]" />
        </label>
      )}

      {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

      <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
        {cur ? "儲存" : "新增分類"}
      </button>

      {cur && (
        <div className="grid grid-cols-2 gap-2 text-sm">
          {!cur.parentId && !cur.isArchived && (
            <button type="button" onClick={() => onAddChild(cur.id)} className="h-10 rounded-xl bg-surface-2">
              新增子分類
            </button>
          )}
          {!cur.systemKey && !cur.isArchived && used > 0 && !hasChildren && (
            <button type="button" onClick={() => setReassign(true)} className="h-10 rounded-xl bg-surface-2">
              重新指定交易
            </button>
          )}
          {!cur.systemKey && (
            <button
              type="button"
              onClick={() =>
                void run(
                  () => updateCategory(db, cur.id, { isArchived: !cur.isArchived }),
                  cur.isArchived ? "已取消封存" : "已封存，歷史交易仍保留",
                )
              }
              className="h-10 rounded-xl bg-surface-2"
            >
              {cur.isArchived ? "取消封存" : "封存"}
            </button>
          )}
          {!cur.systemKey && used === 0 && !hasChildren && (
            <button type="button" onClick={() => setConfirmDel(true)} className="h-10 rounded-xl bg-danger/10 font-medium text-danger">
              刪除
            </button>
          )}
        </div>
      )}
      {cur?.systemKey && <p className="text-xs text-muted">系統分類（例如手續費、股息）供自動記帳使用，可以改名或隱藏，但不能封存或刪除。</p>}
    </form>
      <ConfirmSheet
        open={confirmDel}
        title={`刪除「${cur?.name}」？`}
        message="這個分類沒有任何交易，刪除後無法復原。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDel(false)}
        onConfirm={() => cur && void run(() => deleteCategory(db, cur.id), "已刪除分類")}
      />
    </>
  );
}
