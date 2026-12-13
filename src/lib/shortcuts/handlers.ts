/**
 * 捷徑 API 處理函式（與框架無關）：Next.js Route Handler（Vercel）與 Cloudflare Worker 共用。
 * 以 anon key 呼叫 Supabase 的 shortcut_* 函式（Token 驗證、速率限制、寫入都在資料庫內完成），不使用 Service Role Key。
 */
import {
  API_VERSION,
  ERRORS,
  ShortcutError,
  accountChoices,
  buildShortcutTransaction,
  categoryChoices,
  parseRequest,
  successMessage,
  tokenFromHeader,
  type ErrorCode,
  type ShortcutContext,
} from "@/lib/shortcuts/core";

export interface ShortcutEnv {
  supabaseUrl?: string;
  supabaseKey?: string;
  /** Next.js：交還框架內部錯誤（預先渲染中斷）；Worker 不需要 */
  rethrow?: (e: unknown) => void;
}

/**
 * 直接呼叫 Supabase 的資料庫函式（PostgREST /rest/v1/rpc/<name>），與 supabase-js 的 rpc() 送出的請求相同，
 * 但不必每個請求建立完整的 supabase-js client：Cloudflare 免費方案每個請求只有 10ms CPU。
 */
interface RpcError {
  code?: string;
  message?: string;
}
type RpcResult = { data: unknown; error: RpcError | null };
type Rpc = (fn: string, args: Record<string, unknown>) => Promise<RpcResult>;

function db(env: ShortcutEnv): Rpc {
  const { supabaseUrl: url, supabaseKey: key } = env;
  if (!url || !key) throw new ShortcutError("unavailable", "伺服器尚未設定雲端資料庫");
  return async (fn, args) => {
    let res: Response;
    try {
      res = await fetch(`${url.replace(/\/+$/, "")}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(args),
      });
    } catch {
      return { data: null, error: { message: "network" } };
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      return { data: null, error: { message: "invalid_response" } };
    }
    if (!res.ok) return { data: null, error: (body as RpcError | null) ?? { message: String(res.status) } };
    return { data: body, error: null };
  };
}

const HEADERS = { "Cache-Control": "private, no-store", "X-API-Version": API_VERSION };

export function ok(body: Record<string, unknown>, status = 200) {
  return Response.json({ ok: true, ...body }, { status, headers: HEADERS });
}

export function fail(e: unknown, env: ShortcutEnv) {
  env.rethrow?.(e);
  const err = e instanceof ShortcutError ? e : new ShortcutError("server_error");
  if (!(e instanceof ShortcutError)) console.error("shortcut api", e);
  const { status } = ERRORS[err.code];
  return Response.json({ ok: false, error: { code: err.code, message: err.message }, message: err.message }, { status, headers: HEADERS });
}

function asCode(v: unknown): ErrorCode | null {
  return typeof v === "string" && v in ERRORS ? (v as ErrorCode) : null;
}

/** 驗證 Token（計入每分鐘 30 次的速率限制）並取得使用者的帳戶與分類 */
async function loadContext(rpc: Rpc, request: Request, scope: "lookup:read" | "transactions:write") {
  const token = tokenFromHeader(request.headers.get("authorization"));
  if (!token) throw new ShortcutError("unauthorized");
  const { data, error } = await rpc("shortcut_context", { p_token: token });
  if (error) throw new ShortcutError("unavailable");
  const code = asCode((data as { error?: string } | null)?.error);
  if (code) throw new ShortcutError(code);
  const ctx = data as ShortcutContext;
  if (!ctx.scopes.includes(scope)) throw new ShortcutError("forbidden");
  return { token, ctx };
}

async function insertTransaction(rpc: Rpc, token: string, tx: Record<string, unknown>) {
  const { data, error } = await rpc("shortcut_insert", { p_token: token, p_tx: tx });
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

/** GET /api/v1/shortcuts/accounts：可用帳戶（名稱 → id）與預設帳戶 */
export async function handleAccounts(request: Request, env: ShortcutEnv): Promise<Response> {
  try {
    if (!tokenFromHeader(request.headers.get("authorization"))) throw new ShortcutError("unauthorized");
    const { ctx } = await loadContext(db(env), request, "lookup:read");
    const choices = accountChoices(ctx);
    const def = ctx.accounts.find((a) => a.id === ctx.defaultAccountId);
    return ok({ choices, names: Object.keys(choices), defaultAccount: def ? { id: def.id, name: def.name } : null });
  } catch (e) {
    return fail(e, env);
  }
}

/**
 * GET /api/v1/shortcuts/categories[?type=expense|income]
 * choices：捷徑「從清單中選擇」用的字典（顯示名稱 → 分類 id）；收入分類前面加「收入：」。
 */
export async function handleCategories(request: Request, env: ShortcutEnv): Promise<Response> {
  try {
    if (!tokenFromHeader(request.headers.get("authorization"))) throw new ShortcutError("unauthorized");
    const { ctx } = await loadContext(db(env), request, "lookup:read");
    const t = new URL(request.url).searchParams.get("type");
    const kind = t === "income" || t === "expense" ? t : undefined;
    const choices = categoryChoices(ctx, kind);
    return ok({ choices, names: Object.keys(choices) });
  } catch (e) {
    return fail(e, env);
  }
}

/**
 * POST /api/v1/shortcuts/transactions
 * 標頭：Authorization: Bearer <Token>
 * 內容（JSON）：{ amount, categoryId | category, title?, accountId | account?, type?, toAccountId | toAccount?,
 *               date?, time?, note?, externalId }
 * 未指定帳戶時用 Token 的預設帳戶；未指定日期時間用現在（台北）。相同 externalId 重送不會重複記帳。
 */
export async function handleTransactions(request: Request, env: ShortcutEnv): Promise<Response> {
  try {
    if (!tokenFromHeader(request.headers.get("authorization"))) throw new ShortcutError("unauthorized");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ShortcutError("invalid_json");
    }
    const req = parseRequest(body, request.headers.get("idempotency-key"));
    const rpc = db(env);
    const { token, ctx } = await loadContext(rpc, request, "transactions:write");
    const tx = buildShortcutTransaction(ctx, req);
    const r = await insertTransaction(rpc, token, {
      kind: tx.kind,
      title: tx.title,
      note: tx.note,
      occurredAt: tx.occurredAt,
      occurredDate: tx.occurredDate,
      entries: tx.entries,
      externalId: tx.externalId,
    });
    return ok(
      {
        duplicate: r.duplicate,
        message: successMessage(tx, r.duplicate),
        transaction: { id: r.id, kind: tx.kind, title: tx.title, date: tx.occurredDate, ...tx.summary },
      },
      r.duplicate ? 200 : 201,
    );
  } catch (e) {
    return fail(e, env);
  }
}
