"use client";

import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { AppearancePicker } from "@/components/ui/appearance-picker";
import { COLOR_CHOICES } from "@/components/ui/category-icon";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { useAllTransactions, useTags } from "@/hooks/use-finance-data";
import { createTag, deleteTag, updateTag } from "@/lib/db/repository";
import type { Tag } from "@/lib/domain/types";
import { tagUsage } from "@/lib/finance/query";

export default function TagsPage() {
  const tags = useTags();
  const txs = useAllTransactions();
  const usage = useMemo(() => tagUsage(txs ?? []), [txs]);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Tag | "new" | null>(null);

  const q = query.trim().toLowerCase();
  const list = (tags ?? [])
    .filter((t) => (showArchived || !t.isArchived) && (!q || t.name.toLowerCase().includes(q)))
    .sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0));

  return (
    <div>
      <PageHeader
        title="標籤管理"
        action={
          <button
            onClick={() => setEditing("new")}
            className="flex h-9 items-center gap-1 rounded-full bg-accent px-3.5 text-sm font-semibold text-white"
          >
            <Plus size={16} />
            新增
          </button>
        }
      />
      {(tags?.length ?? 0) > 6 && (
        <label className="mb-3 flex h-10 items-center gap-2 rounded-xl bg-surface px-3">
          <Search size={16} className="text-muted" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋標籤"
            className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
          />
        </label>
      )}
      {tags && list.length === 0 ? (
        <p className="rounded-2xl bg-surface px-4 py-10 text-center text-sm text-muted">
          {q ? "沒有符合的標籤。" : "還沒有標籤。可以在這裡新增，或記帳時直接輸入。"}
        </p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
          {list.map((t) => (
            <li key={t.id}>
              <button
                onClick={() => setEditing(t)}
                className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2/60 ${t.isArchived ? "opacity-50" : ""}`}
              >
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: t.color }} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm">{t.name}</span>
                <span className="num text-xs text-muted">
                  {usage.get(t.id) ?? 0} 筆{t.isArchived && "・已封存"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {tags?.some((t) => t.isArchived) && (
        <button onClick={() => setShowArchived((x) => !x)} className="mt-3 px-1 text-sm text-muted">
          {showArchived ? "隱藏已封存標籤" : "顯示已封存標籤"}
        </button>
      )}
      <p className="mt-4 px-1 text-xs leading-relaxed text-muted">
        標籤和分類不同：一筆交易只有一個分類，但可以有多個標籤（例如「旅遊」「工作」）。在記帳列表的篩選中可以依標籤查詢。
      </p>

      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? "新增標籤" : "編輯標籤"}>
        {editing && (
          <TagEditor
            key={editing === "new" ? "new" : editing.id}
            tag={editing === "new" ? undefined : editing}
            used={editing === "new" ? 0 : (usage.get(editing.id) ?? 0)}
            nextColor={COLOR_CHOICES[(tags?.length ?? 0) % COLOR_CHOICES.length]}
            onDone={() => setEditing(null)}
          />
        )}
      </Sheet>
    </div>
  );
}

function TagEditor({ tag, used, nextColor, onDone }: { tag?: Tag; used: number; nextColor: string; onDone: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const [name, setName] = useState(tag?.name ?? "");
  const [color, setColor] = useState(tag?.color ?? nextColor);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);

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

  return (
    <>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (tag) void run(() => updateTag(db, tag.id, { name, color }), "已儲存標籤");
          else void run(() => createTag(db, { name, color }), `已新增「${name.trim()}」`);
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="標籤名稱"
          maxLength={30}
          autoFocus={!tag}
          className="h-11 w-full rounded-xl bg-surface-2 px-3 text-sm outline-none placeholder:text-muted"
          aria-label="標籤名稱"
        />
        <AppearancePicker color={color} onColor={setColor} showIcons={false} />
        {error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        <button disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
          {tag ? "儲存" : "新增標籤"}
        </button>
        {tag && (
          <>
            <p className="text-xs text-muted">使用中：{used} 筆交易</p>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <button
                type="button"
                onClick={() =>
                  void run(
                    () => updateTag(db, tag.id, { isArchived: !tag.isArchived }),
                    tag.isArchived ? "已取消封存" : "已封存，交易上的標籤仍保留",
                  )
                }
                className="h-10 rounded-xl bg-surface-2"
              >
                {tag.isArchived ? "取消封存" : "封存"}
              </button>
              <button type="button" onClick={() => setConfirmDel(true)} className="h-10 rounded-xl bg-danger/10 font-medium text-danger">
                刪除
              </button>
            </div>
          </>
        )}
      </form>
      <ConfirmSheet
        open={confirmDel}
        title={`刪除「${tag?.name}」標籤？`}
        message={
          used > 0
            ? `會從 ${used} 筆交易上移除這個標籤（交易本身、金額與分類不受影響）。如果只是不想再使用，建議改用「封存」。`
            : "這個標籤沒有被使用。"
        }
        confirmLabel="刪除"
        danger
        onClose={() => setConfirmDel(false)}
        onConfirm={() => tag && void run(() => deleteTag(db, tag.id), "已刪除標籤")}
      />
    </>
  );
}
