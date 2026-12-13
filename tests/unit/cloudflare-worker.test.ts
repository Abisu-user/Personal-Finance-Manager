import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../../cloudflare/worker";

/**
 * Cloudflare Worker 路由：只處理 /api/*，其餘交給靜態資源；API 一律 private, no-store。
 * 不連線到任何外部服務（Supabase、證交所都以假的 fetch 取代）。
 */
const assets = vi.fn(async () => new Response("asset"));
const env: Env = { ASSETS: { fetch: assets }, NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" };
const ctx = { waitUntil: () => undefined };
const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://pfm.test${path}`, init), env, ctx);

afterEach(() => {
  vi.unstubAllGlobals();
  assets.mockClear();
});

describe("Cloudflare Worker", () => {
  it("非 API 請求交給靜態資源", async () => {
    const res = await call("/analysis");
    expect(await res.text()).toBe("asset");
    expect(assets).toHaveBeenCalledOnce();
  });

  it("捷徑 API：沒有 Token 回 401，且不可被快取", async () => {
    const res = await call("/api/v1/shortcuts/categories");
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    const body = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(body).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(assets).not.toHaveBeenCalled();
  });

  it("捷徑 API：Token 無效時回 invalid_token（由資料庫函式判斷）", async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: "invalid_token" }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await call("/api/v1/shortcuts/accounts", { headers: { Authorization: "Bearer pfm_fake" } });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_token");
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/rest/v1/rpc/shortcut_context");
  });

  it("方法不對回 405，未知 API 回 404", async () => {
    expect((await call("/api/v1/shortcuts/transactions")).status).toBe(405);
    expect((await call("/api/v1/shortcuts/categories", { method: "POST" })).status).toBe(405);
    const res = await call("/api/unknown");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("POST 內容不是 JSON 回 invalid_json", async () => {
    const res = await call("/api/v1/shortcuts/transactions", { method: "POST", headers: { Authorization: "Bearer x" }, body: "not json" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_json");
  });

  it("行情轉接：參數檢查與上游失敗", async () => {
    expect((await call("/api/market/month?symbol=@@&month=2026-01")).status).toBe(400);
    expect((await call("/api/market/month?symbol=0050&month=2999-01")).status).toBe(400);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    const res = await call("/api/market/month?symbol=0050&month=2025-01");
    expect(res.status).toBe(502);
  });
});
