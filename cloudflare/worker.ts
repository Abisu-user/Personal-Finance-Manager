/**
 * Cloudflare Worker（只處理 /api/*）。
 *
 * 網站頁面是 Next.js 靜態輸出（out/），由 Cloudflare 靜態資源直接提供：不經過 Worker、不計入每日請求額度。
 * wrangler.jsonc 的 run_worker_first 只把 /api/* 交給這裡：
 * - /api/v1/shortcuts/*：iPhone 捷徑 API（與 Vercel 版共用 src/lib/shortcuts/handlers.ts，路徑、格式、驗證完全相同）
 * - /api/market/month：台股月行情轉接（與 Vercel 版共用 src/lib/market/month-api.ts）
 * 財務 API 一律 private, no-store，不進入任何公共快取。
 */
import { handleAccounts, handleCategories, handleTransactions, type ShortcutEnv } from "@/lib/shortcuts/handlers";
import { fetchMonthUncached, handleMarketMonth } from "@/lib/market/month-api";
import type { MonthQuotes, TwMarket } from "@/lib/market/parse";

export interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  /** 與前端相同的公開設定（Supabase 網址與 anon/publishable key，受 RLS 保護）；以 Worker Secret 設定 */
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
};

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) out.headers.set(k, v);
  return out;
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) => Response.json(body, { status, headers });

type Route = { method: string; run: (request: Request, env: Env, ctx: ExecutionContextLike) => Promise<Response> };
interface ExecutionContextLike {
  waitUntil(p: Promise<unknown>): void;
}

const shortcutEnv = (env: Env): ShortcutEnv => ({ supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL, supabaseKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY });

/**
 * 行情快取：公開資料，用 Cloudflare Cache API（只存在這個資料中心；workers.dev 上若不支援就等於沒有快取，仍可正常運作）。
 * 已結束的月份 30 天、本月 30 分鐘，與 Vercel 版相同。只快取成功的結果，失敗不快取。
 */
function cachedFetcher(ttl: number, ctx: ExecutionContextLike) {
  return async (symbol: string, month: string, hint: TwMarket | null): Promise<MonthQuotes | null> => {
    const key = new Request(`https://market-cache.invalid/month/${symbol}/${month}/${hint ?? "-"}`);
    const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    if (cache) {
      try {
        const hit = await cache.match(key);
        if (hit) return (await hit.json()) as MonthQuotes | null;
      } catch {
        // 快取讀取失敗就直接查上游
      }
    }
    const data = await fetchMonthUncached(symbol, month, hint);
    if (cache) {
      const res = new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` } });
      ctx.waitUntil(cache.put(key, res).catch(() => undefined));
    }
    return data;
  };
}

const ROUTES: Record<string, Route> = {
  "/api/v1/shortcuts/accounts": { method: "GET", run: (r, env) => handleAccounts(r, shortcutEnv(env)) },
  "/api/v1/shortcuts/categories": { method: "GET", run: (r, env) => handleCategories(r, shortcutEnv(env)) },
  "/api/v1/shortcuts/transactions": { method: "POST", run: (r, env) => handleTransactions(r, shortcutEnv(env)) },
  "/api/market/month": {
    method: "GET",
    run: (r, _env, ctx) => handleMarketMonth(r, { past: cachedFetcher(30 * 86400, ctx), current: cachedFetcher(1800, ctx) }),
  },
};

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    const route = ROUTES[pathname.replace(/\/+$/, "")];
    let res: Response;
    if (!route) {
      res = json({ ok: false, error: { code: "not_found", message: "找不到這個 API" } }, 404);
    } else if (request.method === "OPTIONS" || (request.method !== route.method && !(route.method === "GET" && request.method === "HEAD"))) {
      res = new Response(null, { status: 405, headers: { Allow: route.method } });
    } else {
      try {
        res = await route.run(request, env, ctx);
      } catch (e) {
        console.error("api", e);
        res = json({ ok: false, error: { code: "server_error", message: "伺服器發生錯誤" } }, 500);
      }
    }
    return withHeaders(res, { "Cache-Control": "private, no-store" });
  },
};

export default worker;
