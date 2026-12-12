"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

/** 手機為底部抽屜、桌面為置中視窗的統一彈出元件 */
export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center" role="dialog" aria-modal aria-label={title}>
      <button type="button" className="animate-fade absolute inset-0 bg-black/40" aria-label="關閉" onClick={onClose} />
      <div className="animate-sheet pb-safe relative max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl bg-surface md:max-w-md md:rounded-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between bg-surface px-4 pt-3 pb-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-muted hover:bg-surface-2" aria-label="關閉">
            <X size={18} />
          </button>
        </div>
        <div className="px-4 pb-5">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmSheet({
  open,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <p className="text-sm text-muted">{message}</p>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <button type="button" onClick={onClose} className="h-11 rounded-xl bg-surface-2 text-sm font-medium">
          取消
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm();
            onClose();
          }}
          className={`h-11 rounded-xl text-sm font-semibold text-white ${danger ? "bg-danger" : "bg-accent"}`}
        >
          {confirmLabel}
        </button>
      </div>
    </Sheet>
  );
}
