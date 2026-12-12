"use client";

import { useState } from "react";
import { useApp } from "@/components/providers/app-provider";
import { Labeled, fieldClass } from "@/components/scheduled/fields";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { createAsset, updateAsset } from "@/lib/db/investments";
import { lookupSymbol, type LookupResult } from "@/lib/market/quotes";
import type { InvestmentAsset } from "@/lib/domain/types";

/** 新增或修改台股／ETF */
export function AssetSheet({
  open,
  editing,
  onClose,
  onCreated,
}: {
  open: boolean;
  editing?: InvestmentAsset | null;
  onClose: () => void;
  onCreated?: (a: InvestmentAsset) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={editing ? "修改股票資料" : "新增股票／ETF"}>
      {open && <AssetForm editing={editing} onClose={onClose} onCreated={onCreated} />}
    </Sheet>
  );
}

function AssetForm({ editing, onClose, onCreated }: { editing?: InvestmentAsset | null; onClose: () => void; onCreated?: (a: InvestmentAsset) => void }) {
  const { db } = useApp();
  const toast = useToast();
  const [symbol, setSymbol] = useState(editing?.symbol ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [assetClass, setAssetClass] = useState<"stock" | "etf">(editing?.assetClass === "stock" ? "stock" : editing ? "etf" : "etf");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exchange, setExchange] = useState(editing?.exchange ?? "");
  const [found, setFound] = useState<LookupResult | null>(null);
  const [lookup, setLookup] = useState<"idle" | "loading" | "notfound" | "failed">("idle");
  const [nameTouched, setNameTouched] = useState(Boolean(editing));

  async function find(raw = symbol) {
    const code = raw.trim().toUpperCase();
    if (!/^[0-9A-Z]{4,6}$/.test(code)) return;
    setLookup("loading");
    try {
      const r = await lookupSymbol(code);
      if (!r) {
        setFound(null);
        setLookup("notfound");
        return;
      }
      setFound(r);
      setLookup("idle");
      setExchange(r.exchange);
      if (!nameTouched || !name.trim()) setName(r.name);
      if (!editing) setAssetClass(r.assetClass);
    } catch {
      setLookup("failed");
    }
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await updateAsset(db, editing.id, { symbol, name, assetClass, exchange });
        toast({ message: "已更新" });
      } else {
        const a = await createAsset(db, { symbol, name, assetClass, exchange });
        toast({ message: `已新增 ${a.symbol}` });
        onCreated?.(a);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "儲存失敗");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[7rem_1fr] gap-2">
        <Labeled label="代號">
          <input
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              setFound(null);
              setExchange("");
              setLookup("idle");
            }}
            onBlur={() => void find()}
            onKeyDown={(e) => e.key === "Enter" && void find()}
            placeholder="0050"
            autoCapitalize="characters"
            className={`num ${fieldClass}`}
            aria-label="代號"
          />
        </Labeled>
        <Labeled label="名稱">
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            placeholder="元大台灣50"
            className={fieldClass}
            aria-label="名稱"
          />
        </Labeled>
      </div>
      <p className="min-h-4 text-xs text-muted" role="status">
        {lookup === "loading" && "查詢中…"}
        {lookup === "notfound" && "查不到這個代號的成交資料，請確認代號，或直接輸入名稱。"}
        {lookup === "failed" && "暫時無法查詢，請直接輸入名稱。"}
        {lookup === "idle" && found && (
          <>
            {found.exchange === "TPEx" ? "上櫃" : "上市"}・{found.name}
            {found.lastClose && `・${found.lastClose.date} 收盤 ${found.lastClose.close}`}
          </>
        )}
      </p>
      <div>
        <span className="mb-1 block text-xs text-muted">類型（影響賣出時的證交稅）</span>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
          {(
            [
              ["etf", "ETF（稅 0.1%）"],
              ["stock", "股票（稅 0.3%）"],
            ] as const
          ).map(([v, l]) => (
            <button
              key={v}
              onClick={() => setAssetClass(v)}
              aria-pressed={assetClass === v}
              className={`h-8 rounded-lg text-xs ${assetClass === v ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted">目前支援台股與台灣 ETF，幣別為新台幣。美股、基金、債券、外幣之後加入。</p>
      {error && <p className="text-sm text-danger">{error}</p>}
      <button onClick={() => void submit()} disabled={busy} className="h-11 w-full rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50">
        {editing ? "儲存" : "新增"}
      </button>
    </div>
  );
}
