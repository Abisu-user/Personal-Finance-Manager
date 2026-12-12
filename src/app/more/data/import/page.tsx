"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useApp } from "@/components/providers/app-provider";
import { AccountSelect, Labeled, fieldClass } from "@/components/scheduled/fields";
import { Money } from "@/components/ui/money";
import { useToast } from "@/components/ui/toast";
import { useAccounts, useAllTransactions, useCategories, useCategoryMap } from "@/hooks/use-finance-data";
import {
  DIRECTION_LABEL,
  FIELD_LABEL,
  MAX_IMPORT_ROWS,
  buildImportRows,
  commitImport,
  decodeCsv,
  guessMapping,
  headerKey,
  parseCsv,
  summarizeRows,
  type CsvMapping,
  type Direction,
  type ImportRow,
} from "@/lib/data/csv";

const btn = "flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold";
const STATUS_LABEL = { ok: "可匯入", duplicate: "已匯入過", similar: "疑似重複", error: "錯誤" } as const;
const STATUS_TONE = { ok: "text-income", duplicate: "text-muted", similar: "text-muted", error: "text-danger" } as const;
const PREVIEW_LIMIT = 200;

type Field = keyof typeof FIELD_LABEL;

export default function ImportPage() {
  const { db, settings } = useApp();
  const toast = useToast();
  const accounts = useAccounts();
  const categories = useCategories();
  const catMap = useCategoryMap();
  const existing = useAllTransactions();
  const fileRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<{ name: string; encoding: string; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [accountId, setAccountId] = useState("");
  const [includeSimilar, setIncludeSimilar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const usableAccounts = useMemo(() => (accounts ?? []).filter((a) => a.isActive && !a.isArchived), [accounts]);
  const effectiveAccount = accountId || settings?.defaultAccountId || usableAccounts.find((a) => a.currency === "TWD")?.id || "";

  const pick = async (f: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!f) return;
    setDone(null);
    setFileError(null);
    if (f.size > 5 * 1024 * 1024) return setFileError("檔案太大（超過 5 MB），請分成幾個檔案匯入");
    const { text, encoding } = decodeCsv(await f.arrayBuffer());
    const rows = parseCsv(text);
    if (rows.length === 0) return setFileError("檔案是空的，或不是 CSV 格式");
    const saved = (await db.meta.get(headerKey(rows[0])))?.value as { mapping: CsvMapping; accountId: string } | undefined;
    setFile({ name: f.name, encoding, rows });
    setMapping(saved?.mapping ?? guessMapping(rows[0]));
    if (saved?.accountId && usableAccounts.some((a) => a.id === saved.accountId)) setAccountId(saved.accountId);
  };

  const built: ImportRow[] = useMemo(
    () =>
      file && mapping && accounts && categories && existing && effectiveAccount
        ? buildImportRows(file.rows, mapping, { accounts, categories, accountId: effectiveAccount, existing })
        : [],
    [file, mapping, accounts, categories, existing, effectiveAccount],
  );
  const counts = summarizeRows(built);
  const willImport = counts.ok + (includeSimilar ? counts.similar : 0);
  const columns = file ? (mapping?.hasHeader ? file.rows[0] : file.rows[0].map((_, i) => `第 ${i + 1} 欄`)) : [];
  const accName = (id?: string) => accounts?.find((a) => a.id === id)?.name ?? "";

  const set = <K extends keyof CsvMapping>(k: K, v: CsvMapping[K]) => setMapping((m) => (m ? { ...m, [k]: v } : m));

  const run = async () => {
    if (!file || !mapping) return;
    setBusy(true);
    try {
      const n = await commitImport(db, built, includeSimilar);
      await db.meta.put({ key: headerKey(file.rows[0]), value: { mapping, accountId: effectiveAccount } });
      setDone(n);
      setFile(null);
      toast({ message: `已匯入 ${n} 筆交易` });
    } catch (e) {
      toast({ message: e instanceof Error ? `匯入失敗，沒有寫入任何資料：${e.message}` : "匯入失敗，沒有寫入任何資料", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const fieldsFor = (d: Direction): Field[] =>
    d === "two_columns"
      ? ["date", "time", "outAmount", "inAmount", "title", "category", "note", "account"]
      : d === "type_column"
        ? ["date", "time", "amount", "type", "title", "category", "note", "account"]
        : ["date", "time", "amount", "title", "category", "note", "account"];

  return (
    <div>
      <PageHeader title="匯入 CSV" />

      {done !== null && (
        <div className="mb-4 rounded-2xl bg-surface p-4 text-sm" role="status">
          已匯入 <b className="num">{done}</b> 筆交易。
          <Link href="/transactions" className="ml-2 text-accent underline">
            到記帳查看
          </Link>
        </div>
      )}

      <div className="space-y-3 rounded-2xl bg-surface p-4 text-sm">
        <p className="text-xs leading-relaxed text-muted">
          支援銀行、信用卡或其他記帳 App 匯出的 CSV（UTF-8 或 Big5 編碼都可以）。選擇各欄的意義、預覽每一筆結果後才會寫入；
          同一個檔案重複匯入不會產生重複資料。只匯入收入與支出，轉帳與投資請在 App 內輸入。
        </p>
        <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" className="hidden" aria-label="選擇 CSV 檔" onChange={(e) => void pick(e.target.files?.[0])} />
        <button type="button" onClick={() => fileRef.current?.click()} className={`${btn} bg-surface-2`}>
          <FileUp size={16} aria-hidden />
          {file ? "改選其他檔案" : "選擇 CSV 檔"}
        </button>
        {fileError && <p className="text-sm text-danger">{fileError}</p>}
        {file && (
          <p className="text-xs text-muted">
            {file.name}・{file.encoding}・{file.rows.length - (mapping?.hasHeader ? 1 : 0)} 列
            {file.rows.length > MAX_IMPORT_ROWS ? `（一次最多 ${MAX_IMPORT_ROWS} 列）` : ""}
          </p>
        )}
      </div>

      {file && mapping && (
        <>
          <section className="mt-5" aria-label="欄位對應">
            <h2 className="mb-2 px-1 text-sm font-semibold">欄位對應</h2>
            <div className="space-y-3 rounded-2xl bg-surface p-4 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={mapping.hasHeader} onChange={(e) => set("hasHeader", e.target.checked)} className="size-4 accent-accent" />
                第一列是標題
              </label>
              <AccountSelect
                label="匯入到帳戶（沒有帳戶欄或找不到時使用）"
                value={effectiveAccount}
                onChange={setAccountId}
                accounts={usableAccounts.filter((a) => a.currency === "TWD")}
              />
              <Labeled label="收入與支出的判斷方式">
                <select value={mapping.direction} onChange={(e) => set("direction", e.target.value as Direction)} className={fieldClass} aria-label="收入與支出的判斷方式">
                  {(Object.keys(DIRECTION_LABEL) as Direction[]).map((d) => (
                    <option key={d} value={d}>
                      {DIRECTION_LABEL[d]}
                    </option>
                  ))}
                </select>
              </Labeled>
              <div className="grid grid-cols-2 gap-2">
                {fieldsFor(mapping.direction).map((f) => (
                  <Labeled key={f} label={FIELD_LABEL[f] + (f === "date" || f === "amount" || f === "outAmount" || f === "inAmount" || f === "type" ? "（必填）" : "")}>
                    <select value={mapping[f]} onChange={(e) => set(f, Number(e.target.value))} className={fieldClass} aria-label={FIELD_LABEL[f]}>
                      <option value={-1}>不使用</option>
                      {columns.map((c, i) => (
                        <option key={i} value={i}>
                          {c || `第 ${i + 1} 欄`}
                        </option>
                      ))}
                    </select>
                  </Labeled>
                ))}
              </div>
              <p className="text-xs text-muted">分類依名稱對應（子分類可寫「餐飲／午餐」），找不到時用「其他」。下次匯入相同格式的檔案會記住這些設定。</p>
            </div>
          </section>

          <section className="mt-5" aria-label="匯入預覽">
            <h2 className="mb-2 px-1 text-sm font-semibold">預覽</h2>
            <div className="rounded-2xl bg-surface p-4 text-sm">
              <div className="grid grid-cols-4 gap-1 text-center text-xs">
                {(Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).map((k) => (
                  <div key={k} className="rounded-lg bg-surface-2 py-2">
                    <div className={`num text-base font-semibold ${STATUS_TONE[k]}`}>{counts[k]}</div>
                    {STATUS_LABEL[k]}
                  </div>
                ))}
              </div>
              {counts.similar > 0 && (
                <label className="mt-3 flex items-start gap-2 text-xs">
                  <input type="checkbox" checked={includeSimilar} onChange={(e) => setIncludeSimilar(e.target.checked)} className="mt-0.5 size-4 accent-accent" />
                  也匯入「疑似重複」的 {counts.similar} 筆（同一天、同金額、同帳戶已有手動記錄）
                </label>
              )}
              <ul className="mt-3 divide-y divide-line">
                {built.slice(0, PREVIEW_LIMIT).map((r) => (
                  <li key={r.line} className="py-2">
                    <div className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-xs text-muted">第 {r.line} 列</span>
                      <span className="min-w-0 flex-1 truncate">
                        {r.status === "error" ? (
                          <span className="text-danger">{r.error}</span>
                        ) : (
                          <>
                            {r.date}　{r.title || catMap.get(r.categoryId!)?.name}
                            <span className="ml-1 text-xs text-muted">
                              {catMap.get(r.categoryId!)?.name}・{accName(r.accountId)}
                            </span>
                          </>
                        )}
                      </span>
                      {r.amount && <Money value={r.amount} tone={r.kind === "income" ? "income" : undefined} className="shrink-0 text-sm" />}
                    </div>
                    <div className={`pl-14 text-xs ${STATUS_TONE[r.status]}`}>
                      {STATUS_LABEL[r.status]}
                      {r.warnings.length ? `・${r.warnings.join("；")}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
              {built.length > PREVIEW_LIMIT && <p className="mt-2 text-xs text-muted">只顯示前 {PREVIEW_LIMIT} 列，匯入會處理全部。</p>}
            </div>
          </section>

          <div className="mt-5">
            <button type="button" onClick={run} disabled={busy || willImport === 0} className={`${btn} bg-accent text-white disabled:opacity-50`}>
              {busy ? "匯入中…" : willImport ? `匯入 ${willImport} 筆` : "沒有可匯入的資料"}
            </button>
            {counts.error > 0 && <p className="mt-2 text-center text-xs text-muted">有錯誤的 {counts.error} 列不會匯入。</p>}
          </div>
        </>
      )}
    </div>
  );
}
