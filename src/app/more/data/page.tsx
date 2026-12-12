"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronRight, Download, FileUp, History } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { ConfirmSheet, Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  ENTITY_LABEL,
  backupBlob,
  backupFileName,
  createBackup,
  getSafetyBackup,
  lastBackupAt,
  markBackedUp,
  parseBackup,
  previewRestore,
  restoreBackup,
  summarizeBackup,
  undoRestore,
  type BackupFile,
  type RestoreMode,
  type RestoreReport,
} from "@/lib/data/backup";
import { csvFileName, tradesCsv, transactionsCsv } from "@/lib/data/csv";
import { downloadBlob, textBlob } from "@/lib/utils/download";
import { localDate, monthRange, shiftMonth } from "@/lib/utils/time";

const fmt = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso))
    : "從未備份";

const btn = "flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold";

type Range = "all" | "month" | "last" | "year" | "custom";
const RANGE_LABEL: Record<Range, string> = { all: "全部", month: "本月", last: "上個月", year: "今年", custom: "自訂" };

export default function DataPage() {
  const { db, settings } = useApp();
  const toast = useToast();
  const syncOn = Boolean(settings?.cloudSyncEnabled);
  const [last, setLast] = useState<string | null | undefined>(undefined);
  const [hasSafety, setHasSafety] = useState(false);
  const [photos, setPhotos] = useState(true);
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<{ file: BackupFile; name: string } | null>(null);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const [range, setRange] = useState<Range>("all");
  const today = localDate();
  const [from, setFrom] = useState(monthRange(today).from);
  const [to, setTo] = useState(today);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([lastBackupAt(db), getSafetyBackup(db)]).then(([l, s]) => {
      if (!alive) return;
      setLast(l);
      setHasSafety(Boolean(s));
    });
    return () => {
      alive = false;
    };
  }, [db, restore]);

  const doBackup = async () => {
    setBusy(true);
    try {
      const file = await createBackup(db, { photos });
      downloadBlob(backupBlob(file), backupFileName());
      await markBackedUp(db);
      setLast(new Date().toISOString());
      toast({ message: "已下載備份檔，請存到「檔案」或雲端硬碟" });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "備份失敗", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 200 * 1024 * 1024) {
      setErrors(["檔案太大（超過 200 MB）"]);
      return;
    }
    const r = parseBackup(await f.text());
    if (!r.file) setErrors(r.errors);
    else setRestore({ file: r.file, name: f.name });
    if (fileRef.current) fileRef.current.value = "";
  };

  const rangeOf = (): { from?: string; to?: string } => {
    if (range === "all") return {};
    if (range === "month") return monthRange(today);
    if (range === "last") return monthRange(shiftMonth(today, -1));
    if (range === "year") return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    return { from, to };
  };

  const exportTx = async () => {
    const r = rangeOf();
    const { csv, count } = transactionsCsv(await db.transactions.toArray(), {
      accounts: await db.accounts.toArray(),
      categories: await db.categories.toArray(),
      tags: await db.tags.toArray(),
    }, r);
    if (!count) return toast({ message: "這段期間沒有交易" });
    downloadBlob(textBlob(csv), csvFileName(r.from ? `pfm-transactions-${r.from.replaceAll("-", "")}-${(r.to ?? today).replaceAll("-", "")}` : "pfm-transactions"));
    toast({ message: `已匯出 ${count} 筆交易` });
  };

  const exportTrades = async () => {
    const { csv, count } = tradesCsv(await db.investmentTrades.toArray(), {
      assets: await db.investmentAssets.toArray(),
      accounts: await db.accounts.toArray(),
    });
    if (!count) return toast({ message: "沒有投資交易" });
    downloadBlob(textBlob(csv), csvFileName("pfm-investment-trades"));
    toast({ message: `已匯出 ${count} 筆投資交易` });
  };

  return (
    <div>
      <PageHeader title="備份與資料" />

      <div className="rounded-2xl bg-surface px-4 py-3 text-xs leading-relaxed text-muted">
        {syncOn
          ? "雲端同步已開啟，資料同時保存在這台裝置與雲端。免費雲端沒有自動備份，仍建議偶爾下載一份備份。"
          : "資料只存在這台裝置的瀏覽器中，無法保證永久保存：清除網站資料、換手機或系統清理空間都可能讓資料消失。請定期下載備份，存到「檔案」或雲端硬碟。"}
      </div>

      {/* 備份 */}
      <section className="mt-5" aria-label="完整備份">
        <h2 className="mb-2 px-1 text-sm font-semibold">完整備份</h2>
        <div className="space-y-3 rounded-2xl bg-surface p-4 text-sm">
          <div className="flex justify-between gap-3">
            <span className="text-muted">上次備份</span>
            <span>{last === undefined ? "…" : fmt(last)}</span>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={photos} onChange={(e) => setPhotos(e.target.checked)} className="size-4 accent-accent" />
            包含交易照片（檔案會比較大）
          </label>
          <p className="text-xs leading-relaxed text-muted">
            包含帳戶、分類、標籤、交易、投資、重複交易、分期與設定，可在任何裝置完整還原。備份檔含有你的財務資料，請妥善保管。
          </p>
          <button type="button" onClick={doBackup} disabled={busy} className={`${btn} bg-accent text-white disabled:opacity-50`}>
            <Download size={16} aria-hidden />
            {busy ? "準備中…" : "下載完整備份"}
          </button>
        </div>
      </section>

      {/* 還原 */}
      <section className="mt-5" aria-label="從備份還原">
        <h2 className="mb-2 px-1 text-sm font-semibold">從備份還原</h2>
        <div className="space-y-3 rounded-2xl bg-surface p-4 text-sm">
          <p className="text-xs leading-relaxed text-muted">
            選擇備份檔後會先顯示預覽，確認後才會寫入。還原前會自動保存一份「安全備份」。
            {syncOn ? "雲端同步開啟時只能用「合併」（加入目前沒有的資料），避免同時改掉雲端與其他裝置的資料。" : ""}
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-label="選擇備份檔"
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
          <button type="button" onClick={() => fileRef.current?.click()} className={`${btn} bg-surface-2`}>
            <FileUp size={16} aria-hidden />
            選擇備份檔
          </button>
          {hasSafety && (
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              <button
                type="button"
                onClick={async () => {
                  const s = await getSafetyBackup(db);
                  if (s) downloadBlob(backupBlob(s), backupFileName("pfm-safety-backup", new Date(s.exportedAt)));
                }}
                className="rounded-xl bg-surface-2 px-3 py-2 text-xs font-medium"
              >
                下載還原前的安全備份
              </button>
              {!syncOn && (
                <button type="button" onClick={() => setUndoOpen(true)} className="flex items-center gap-1 rounded-xl bg-surface-2 px-3 py-2 text-xs font-medium">
                  <History size={14} aria-hidden />
                  復原到還原前
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 匯出 CSV */}
      <section className="mt-5" aria-label="匯出 CSV">
        <h2 className="mb-2 px-1 text-sm font-semibold">匯出 CSV（Excel、Numbers 可開啟）</h2>
        <div className="space-y-3 rounded-2xl bg-surface p-4 text-sm">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="匯出期間">
            {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={range === r}
                onClick={() => setRange(r)}
                className={`rounded-full px-3 py-1.5 text-xs ${range === r ? "bg-accent text-white" : "bg-surface-2"}`}
              >
                {RANGE_LABEL[r]}
              </button>
            ))}
          </div>
          {range === "custom" && (
            <div className="grid grid-cols-2 gap-2">
              <Labeled label="開始日期">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={fieldClass} />
              </Labeled>
              <Labeled label="結束日期">
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={fieldClass} />
              </Labeled>
            </div>
          )}
          <button type="button" onClick={exportTx} className={`${btn} bg-surface-2`}>
            <Download size={16} aria-hidden />
            匯出交易
          </button>
          <button type="button" onClick={exportTrades} className={`${btn} bg-surface-2`}>
            <Download size={16} aria-hidden />
            匯出投資交易
          </button>
        </div>
      </section>

      {/* 匯入 CSV */}
      <section className="mt-5" aria-label="匯入 CSV">
        <h2 className="mb-2 px-1 text-sm font-semibold">匯入</h2>
        <Link href="/more/data/import" className="flex items-center justify-between rounded-2xl bg-surface px-4 py-3.5 text-sm">
          <span>
            匯入 CSV（銀行、信用卡、其他記帳 App）
            <span className="mt-0.5 block text-xs text-muted">選擇欄位對應、預覽後再匯入</span>
          </span>
          <ChevronRight size={16} className="shrink-0 text-muted" />
        </Link>
      </section>

      <ErrorSheet errors={errors} onClose={() => setErrors(null)} />
      {restore && (
        <RestoreSheet
          file={restore.file}
          name={restore.name}
          syncOn={syncOn}
          onClose={() => setRestore(null)}
        />
      )}
      <ConfirmSheet
        open={undoOpen}
        title="復原到還原前？"
        message="資料會回到上次還原之前的狀態，還原之後新增或修改的資料會被標記為刪除。"
        confirmLabel="復原"
        danger
        onClose={() => setUndoOpen(false)}
        onConfirm={async () => {
          try {
            const r = await undoRestore(db);
            toast({ message: `已復原（新增 ${r.added}、更新 ${r.updated}、刪除 ${r.deleted}）` });
          } catch (e) {
            toast({ message: e instanceof Error ? e.message : "復原失敗", tone: "error" });
          }
        }}
      />
    </div>
  );
}

function ErrorSheet({ errors, onClose }: { errors: string[] | null; onClose: () => void }) {
  return (
    <Sheet open={Boolean(errors)} onClose={onClose} title="無法使用這個備份檔">
      <ul className="list-disc space-y-1 pl-5 text-sm text-danger">
        {(errors ?? []).map((e, i) => (
          <li key={i}>{e}</li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">沒有寫入任何資料。</p>
      <button type="button" onClick={onClose} className={`${btn} mt-4 bg-surface-2`}>
        關閉
      </button>
    </Sheet>
  );
}

function ReportLines({ report }: { report: RestoreReport }) {
  if (report.mode === "merge") {
    const r = report.merge;
    const added = Object.entries(r.added).filter(([, n]) => n);
    return (
      <ul className="space-y-1 text-sm">
        {added.length ? (
          added.map(([k, n]) => (
            <li key={k}>
              新增{ENTITY_LABEL[k as keyof typeof ENTITY_LABEL]} <b className="num">{n}</b> 筆
            </li>
          ))
        ) : (
          <li>沒有需要加入的資料（備份內容都已存在）</li>
        )}
        {r.existing > 0 && <li className="text-muted">已存在、保留目前版本：{r.existing} 筆</li>}
        {r.matched > 0 && <li className="text-muted">同名分類／標籤、同代號投資標的沿用目前的：{r.matched} 筆</li>}
      </ul>
    );
  }
  const r = report.overwrite;
  return (
    <ul className="space-y-1 text-sm">
      <li>新增 <b className="num">{r.added}</b> 筆、更新 <b className="num">{r.updated}</b> 筆</li>
      <li className={r.deleted ? "text-danger" : ""}>
        備份中沒有、標記為刪除：<b className="num">{r.deleted}</b> 筆
      </li>
      <li className="text-muted">相同不變：{r.unchanged} 筆{r.photos ? `；加入照片 ${r.photos} 張` : ""}</li>
    </ul>
  );
}

function RestoreSheet({ file, name, syncOn, onClose }: { file: BackupFile; name: string; syncOn: boolean; onClose: () => void }) {
  const { db } = useApp();
  const toast = useToast();
  const [mode, setMode] = useState<RestoreMode>("merge");
  const [preview, setPreview] = useState<RestoreReport | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const summary = summarizeBackup(file);

  useEffect(() => {
    let alive = true;
    void previewRestore(db, file, mode).then((p) => alive && setPreview(p));
    return () => {
      alive = false;
    };
  }, [db, file, mode]);

  const run = async () => {
    setBusy(true);
    try {
      const r = await restoreBackup(db, file, mode);
      const n = r.mode === "merge" ? Object.values(r.merge.added).reduce((s, x) => s + (x ?? 0), 0) : r.overwrite.added + r.overwrite.updated + r.overwrite.deleted;
      toast({ message: r.mode === "merge" ? `已合併，加入 ${n} 筆資料` : `已覆蓋還原（變更 ${n} 筆）` });
      onClose();
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : "還原失敗，沒有寫入任何資料", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="還原預覽">
      <div className="space-y-4 text-sm">
        <div className="rounded-xl bg-surface-2 p-3">
          <div className="truncate font-medium">{name}</div>
          <div className="mt-1 text-xs text-muted">備份時間：{fmt(summary.exportedAt || null)}</div>
          {summary.firstDate && (
            <div className="text-xs text-muted">
              交易期間：{summary.firstDate} ～ {summary.lastDate}
            </div>
          )}
          <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-xs">
            {Object.entries(summary.counts)
              .filter(([, n]) => n)
              .map(([k, n]) => (
                <span key={k}>
                  {ENTITY_LABEL[k as keyof typeof ENTITY_LABEL]} <span className="num">{n}</span>
                </span>
              ))}
          </div>
        </div>

        <div role="radiogroup" aria-label="還原方式" className="space-y-2">
          {(["merge", "overwrite"] as const).map((m) => {
            const disabled = m === "overwrite" && syncOn;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                disabled={disabled}
                onClick={() => setMode(m)}
                className={`w-full rounded-xl border p-3 text-left disabled:opacity-50 ${mode === m ? "border-accent" : "border-line"}`}
              >
                <div className="font-medium">{m === "merge" ? "合併（建議）" : "覆蓋"}</div>
                <div className="mt-0.5 text-xs text-muted">
                  {m === "merge"
                    ? "只加入備份中有、目前沒有的資料；目前的資料都不會被改動。"
                    : disabled
                      ? "雲端同步開啟時無法使用。"
                      : "讓資料與備份完全相同；備份中沒有的資料會標記為刪除（可用「復原到還原前」找回）。"}
                </div>
              </button>
            );
          })}
        </div>

        <div>
          <div className="mb-1 text-xs text-muted">還原後的變化</div>
          {preview && preview.mode === mode ? <ReportLines report={preview} /> : <div className="text-xs text-muted">計算中…</div>}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className={`${btn} bg-surface-2`}>
            取消
          </button>
          <button
            type="button"
            disabled={busy || !preview}
            onClick={() => (mode === "overwrite" ? setConfirm(true) : void run())}
            className={`${btn} text-white disabled:opacity-50 ${mode === "overwrite" ? "bg-danger" : "bg-accent"}`}
          >
            {busy ? "還原中…" : mode === "merge" ? "合併還原" : "覆蓋還原"}
          </button>
        </div>
      </div>
      <ConfirmSheet
        open={confirm}
        title="確定要覆蓋還原？"
        message="目前的資料會變成與備份相同，備份中沒有的資料會標記為刪除。還原前會自動保存安全備份，之後可在本頁「復原到還原前」。"
        confirmLabel="覆蓋還原"
        danger
        onClose={() => setConfirm(false)}
        onConfirm={() => void run()}
      />
    </Sheet>
  );
}
