/* Personal Finance Manager Service Worker（由 scripts/build-sw.mjs 產生 public/sw.js，請勿直接修改 public/sw.js）
 *
 * 只快取「網站檔案」（HTML、JS、CSS、圖示），絕不讀寫 IndexedDB 財務資料。
 * 清除快取 ≠ 清除財務資料。
 */
const VERSION = "__BUILD_ID__";
const SHELL_CACHE = `pfm-shell-${VERSION}`;
const STATIC_CACHE = "pfm-static-v1"; // /_next/static 檔名含雜湊，可跨版本共用
const APP_ROUTES = ["/", "/transactions", "/add", "/investments", "/investments/asset", "/analysis", "/more", "/more/accounts", "/more/cards", "/more/recurring", "/more/installments", "/more/categories", "/more/tags", "/more/settings", "/more/shortcuts", "/more/shortcuts/guide", "/more/data", "/more/data/import", "/more/account", "/more/account/password", "/more/sync", "/auth/callback", "/offline"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      // 個別加入，單一路由失敗不影響其他
      await Promise.all(
        APP_ROUTES.map((url) =>
          fetch(url, { cache: "no-store" })
            .then((res) => (res.ok ? cache.put(url, res) : undefined))
            .catch(() => undefined),
        ),
      );
    }),
  );
  // 不自動 skipWaiting：等使用者在 UI 點選「重新整理」
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // 只刪除舊版本的網站殼層快取
      await Promise.all(keys.filter((k) => k.startsWith("pfm-shell-") && k !== SHELL_CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

function isFinancialApi(url) {
  return url.pathname.startsWith("/api/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase、行情 API 不經過快取
  if (isFinancialApi(url)) return; // 財務 API 一律不快取

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        try {
          const res = await Promise.race([
            fetch(req),
            new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
          ]);
          if (res.ok) cache.put(url.pathname, res.clone());
          return res;
        } catch {
          return (
            (await cache.match(url.pathname)) ||
            (await cache.match("/")) ||
            (await cache.match("/offline")) ||
            new Response("離線中", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } })
          );
        }
      })(),
    );
    return;
  }

  // RSC 與其他同源 GET：網路優先，失敗時使用快取
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const res = await fetch(req);
        if (res.ok && res.type === "basic") cache.put(req, res.clone());
        return res;
      } catch {
        const hit = await cache.match(req);
        if (hit) return hit;
        throw new Error("offline");
      }
    })(),
  );
});
