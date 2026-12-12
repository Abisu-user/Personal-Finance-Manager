"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { useApp } from "@/components/providers/app-provider";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { MAX_ATTACHMENTS, deleteAttachment } from "@/lib/attachments";
import type { Attachment } from "@/lib/domain/types";

/** 以 object URL 顯示 Blob，卸載時釋放 */
function useObjectUrl(blob: Blob | null) {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

function Thumb({ blob, label, onClick, onRemove }: { blob: Blob; label: string; onClick?: () => void; onRemove?: () => void }) {
  const url = useObjectUrl(blob);
  return (
    <div className="relative h-16 w-16 shrink-0">
      <button type="button" onClick={onClick} className="h-full w-full overflow-hidden rounded-lg bg-surface-2" aria-label={label}>
        {/* eslint-disable-next-line @next/next/no-img-element -- 本機 Blob，不經過 Next 圖片最佳化 */}
        {url && <img src={url} alt="" className="h-full w-full object-cover" />}
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} className="absolute -top-1.5 -right-1.5 rounded-full bg-ink p-0.5 text-bg" aria-label={`移除${label}`}>
          <X size={12} />
        </button>
      )}
    </div>
  );
}

/** 記帳表單中的照片：新增時先暫存，儲存交易後才寫入；編輯時同時顯示已存的照片 */
export function AttachmentPicker({
  transactionId,
  staged,
  onStage,
}: {
  transactionId?: string;
  staged: File[];
  onStage: (files: File[]) => void;
}) {
  const { db } = useApp();
  const saved = useLiveQuery(
    async () => (transactionId ? db.attachments.where("transactionId").equals(transactionId).sortBy("createdAt") : []),
    [db, transactionId],
  );
  const input = useRef<HTMLInputElement>(null);
  const total = (saved?.length ?? 0) + staged.length;

  return (
    <div className="rounded-xl bg-surface px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between text-xs text-muted">
        <span>照片（只存在這台裝置，不會同步）</span>
        <span>
          {total}/{MAX_ATTACHMENTS}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {saved?.map((a, i) => (
          <SavedThumb key={a.id} attachment={a} index={i} />
        ))}
        {staged.map((f, i) => (
          <Thumb key={`${f.name}-${i}`} blob={f} label={`待加入的照片 ${i + 1}`} onRemove={() => onStage(staged.filter((_, j) => j !== i))} />
        ))}
        {total < MAX_ATTACHMENTS && (
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="flex h-16 w-16 flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-line text-xs text-muted"
          >
            <Camera size={18} />
            加照片
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label="選擇照片"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])].slice(0, MAX_ATTACHMENTS - total);
          if (files.length) onStage([...staged, ...files]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function SavedThumb({ attachment, index }: { attachment: Attachment; index: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Thumb blob={attachment.blob} label={`照片 ${index + 1}`} onClick={() => setOpen(true)} />
      <PhotoViewer attachment={open ? attachment : null} onClose={() => setOpen(false)} />
    </>
  );
}

function PhotoViewer({ attachment, onClose }: { attachment: Attachment | null; onClose: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const url = useObjectUrl(attachment?.blob ?? null);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Sheet open={!!attachment} onClose={onClose} title="照片">
        {url && (
          <div className="space-y-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- 本機 Blob */}
            <img src={url} alt="交易照片" className="max-h-[60dvh] w-full rounded-xl object-contain" />
            <button onClick={() => setConfirm(true)} className="h-11 w-full rounded-xl bg-danger/10 text-sm font-semibold text-danger">
              刪除這張照片
            </button>
          </div>
        )}
      </Sheet>
      <ConfirmSheet
        open={confirm}
        title="刪除這張照片？"
        message="照片只存在這台裝置，刪除後無法復原。"
        confirmLabel="刪除"
        danger
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          if (!attachment) return;
          await deleteAttachment(db, attachment.id);
          setConfirm(false);
          onClose();
          toast({ message: "已刪除照片" });
        }}
      />
    </>
  );
}

/** 交易明細中的照片列（唯讀縮圖，點開可放大或刪除） */
export function AttachmentStrip({ transactionId }: { transactionId: string }) {
  const { db } = useApp();
  const items = useLiveQuery(() => db.attachments.where("transactionId").equals(transactionId).sortBy("createdAt"), [db, transactionId]);
  if (!items?.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2" aria-label="照片">
      {items.map((a, i) => (
        <SavedThumb key={a.id} attachment={a} index={i} />
      ))}
    </div>
  );
}
