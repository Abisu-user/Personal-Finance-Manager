import { unstable_rethrow } from "next/navigation";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ERRORS, ShortcutError, type ErrorCode, type ShortcutContext, API_VERSION, tokenFromHeader } from "@/lib/shortcuts/core";

/**
 * 捷徑 API 的伺服器端：以 anon key 呼叫 Supabase 的 shortcut_* 函式（Token 驗證、速率限制、
 * 寫入都在資料庫內完成），不使用 Service Role Key。
 */
let client: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new ShortcutError("unavailable", "伺服器尚未設定雲端資料庫");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

const HEADERS = { "Cache-Control": "no-store", "X-API-Version": API_VERSION };

export function ok(body: Record<string, unknown>, status = 200) {
  return Response.json({ ok: true, ...body }, { status, headers: HEADERS });
}

export function fail(e: unknown) {
  // 建置時的預先渲染：讀取 request.headers 會丟出 Next.js 內部錯誤，必須交還給 Next.js（改為每次請求時執行）
  unstable_rethrow(e);
  const err = e instanceof ShortcutError ? e : new ShortcutError("server_error");
  if (!(e instanceof ShortcutError)) console.error("shortcut api", e);
  const { status } = ERRORS[err.code];
  return Response.json({ ok: false, error: { code: err.code, message: err.message }, message: err.message }, { status, headers: HEADERS });
}

function asCode(v: unknown): ErrorCode | null {
  return typeof v === "string" && v in ERRORS ? (v as ErrorCode) : null;
}

/** 驗證 Token（計入每分鐘 30 次的速率限制）並取得使用者的帳戶與分類 */
export async function loadContext(request: Request, scope: "lookup:read" | "transactions:write"): Promise<{ token: string; ctx: ShortcutContext }> {
  const token = tokenFromHeader(request.headers.get("authorization"));
  if (!token) throw new ShortcutError("unauthorized");
  const { data, error } = await db().rpc("shortcut_context", { p_token: token });
  if (error) throw new ShortcutError("unavailable");
  const code = asCode((data as { error?: string } | null)?.error);
  if (code) throw new ShortcutError(code);
  const ctx = data as ShortcutContext;
  if (!ctx.scopes.includes(scope)) throw new ShortcutError("forbidden");
  return { token, ctx };
}

export async function insertTransaction(token: string, tx: Record<string, unknown>): Promise<{ id: string; duplicate: boolean }> {
  const { data, error } = await db().rpc("shortcut_insert", { p_token: token, p_tx: tx });
  if (error) {
    // 資料庫觸發器的分錄驗證錯誤（例如「分錄不平衡」）
    if (error.code === "P0001") throw new ShortcutError("invalid_request", error.message);
    throw new ShortcutError("unavailable");
  }
  const r = data as { error?: string; id?: string; duplicate?: boolean };
  const code = asCode(r.error);
  if (code) throw new ShortcutError(code);
  if (r.error) throw new ShortcutError("invalid_request");
  return { id: r.id!, duplicate: Boolean(r.duplicate) };
}
