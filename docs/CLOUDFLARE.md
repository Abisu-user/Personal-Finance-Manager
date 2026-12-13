# Cloudflare 部署（Workers 免費方案）

2026-12-13 起新增 Cloudflare 部署，與 Vercel 並存（原因：Vercel Team 的 Fast Origin Transfer 免費額度用完）。
只換網站部署平台：資料庫仍是原 Supabase 專案 `fkurkaifadhhhzcmzizf`，沒有任何結構或資料變更。

- 網址：https://personal-finance-manager.abisu.workers.dev
- Worker 名稱：`personal-finance-manager`（帳號的 workers.dev 子網域：`abisu`）
- 不使用付費功能、自訂網域、KV、D1、R2、Cron Trigger。

## 架構

| 請求 | 由誰處理 | 計入每日 10 萬次 Worker 請求？ |
| --- | --- | --- |
| 頁面、JS、CSS、圖示、`sw.js`、manifest | Cloudflare 靜態資源（`out/`） | 否（免費、不限次數） |
| `/api/v1/shortcuts/*`（iPhone 捷徑） | `cloudflare/worker.ts` | 是 |
| `/api/market/month`（台股月行情轉接） | `cloudflare/worker.ts` | 是 |

- 所有頁面本來就是「用戶端開啟本機資料庫後才渲染」，伺服器只產生靜態殼層，所以改用 Next.js 靜態輸出（`output: "export"`）不會少功能。
  沒有 SSR、Server Actions、Middleware、`cookies()`；Supabase 登入在瀏覽器端（`@supabase/ssr` 的 browser client，存在 localStorage）。
- 沒有採用 OpenNext／vinext：每次開頁面都要經過 Worker（計入額度、受 10ms CPU 限制），且需要大幅調整；靜態輸出＋小 Worker 改動最少。
- Worker 與 Vercel 的 Route Handler 共用同一套程式：
  - `src/lib/shortcuts/handlers.ts`（捷徑 API：路徑、Request/Response 格式、Token 驗證、速率限制、防重複 `externalId` 完全相同）
  - `src/lib/market/month-api.ts`（行情轉接）
- 財務 API 一律 `Cache-Control: private, no-store`，不進任何公共快取。行情（公開資料）用 Cloudflare Cache API：已結束月份 30 天、本月 30 分鐘（與 Vercel 版相同）；workers.dev 上若不生效就等於不快取，仍可運作。

### 與 Vercel 版的差異（只影響 `PFM_TARGET=cloudflare` 建置）

- `next.config.ts`：靜態輸出、關閉 Cache Components／Partial Prefetching（靜態輸出不支援）、`pageExtensions: ["tsx"]`（排除 `app/api/**/route.ts` 與 `app/manifest.ts`）。
- `app/layout.tsx`：Cloudflare 版手動連結 `/manifest.webmanifest`；內容由 `scripts/build-cloudflare.mjs` 從同一個 `app/manifest.ts` 產生。
- 標頭：靜態資源用 `out/_headers`（`sw.js` 不快取、`/_next/static` 長期快取、安全標頭），API 由 Worker 加上。
- Next.js 靜態輸出把分段預先載入檔寫成 `X/__next.a/b/__PAGE__.txt`，但用戶端要求 `X/__next.a.b.__PAGE__.txt`；建置腳本另外放一份用戶端要求的檔名，避免頁面切換多一次 404 而偶爾逾時（E2E 曾因此間歇失敗）。

## 指令

```
npm run cf:build      # 靜態輸出到 out/
npm run cf:typecheck  # Worker 型別檢查（不含 Node 型別，確認可在 Workers 執行）
npm run cf:dev        # 本機 Cloudflare 執行環境（workerd），http://localhost:8787
npm run cf:deploy     # 建置並部署
npm run cf:secrets    # 從 .env.local 設定 Worker Secret（只有 Supabase 網址與 anon key，不印出值）
PW_TARGET=cloudflare npx playwright test   # E2E 改測 Cloudflare 版（wrangler dev）
```

`npm run build`／`npm run test:e2e` 照舊測 Vercel 版。

## 環境變數

| 名稱 | 種類 | Cloudflare 設定方式 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 公開 | 建置時從 `.env.local` 嵌入前端；Worker 用 Secret |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 公開（受 RLS 保護） | 同上 |

沒有任何伺服器端機密：沒有 Service Role Key、行情 API Key、Cron Secret。捷徑 Token 只以雜湊存在 Supabase。

## 免費額度

- Worker 大小：94 KiB（gzip 26 KiB）；靜態檔 173 個（上限 20,000）。
- 實測 CPU（2026-12-13，wrangler tail）：捷徑 API 0–5ms、行情轉接 1–3ms（上限 10ms）。捷徑 API 直接呼叫 PostgREST 的 `/rest/v1/rpc/shortcut_*`，不每次建立 supabase-js client（原本 6–15ms）。
- 線上驗證：Edge 實測 Service Worker 啟用、manifest 正確、離線可開啟已造訪過的頁面（離線快取邏輯與 Vercel 版相同：頁面的程式檔在第一次線上開啟時才快取）。
- 只有捷徑與行情會用到 Worker 請求；行情在打開 App 時依持有資產更新，沒有排程、沒有輪詢。
- 帳號目前只有這一個 Worker；LiftLog 部署到同一帳號後共用每日 10 萬次。

## 不同網址＝不同的本機資料

Cloudflare 網址與 Vercel 網址是不同來源（origin），**不共用** IndexedDB、localStorage、Service Worker、登入狀態。

- 開啟雲端同步的帳號：在新網址登入並開啟同步，就會從 Supabase 下載資料。
- 只存在舊網址本機的資料（未登入的本機模式、或尚未同步完成的修改）：先在舊網址登入並同步（或用「備份與資料」下載備份，再到新網址以「合併」還原）。不要清除舊網址的網站資料。
- 新網址需要重新「加入主畫面」。

## Supabase Auth 網址（需使用者同意後設定）

密碼登入不受影響。註冊確認信、忘記密碼信會連回 `/auth/callback`，需要在 Supabase → Authentication → URL Configuration 的 Redirect URLs **新增**：

```
https://personal-finance-manager.abisu.workers.dev/**
```

保留原本的 Vercel 網址與 localhost，Site URL 不變。

## iPhone 捷徑

只要把捷徑裡的網址前半段換成 `https://personal-finance-manager.abisu.workers.dev`，其他（方法、標頭 `Authorization: Bearer <Token>`、JSON 內容）都不變，原本的 Token 可以沿用。

## Vercel 自動建置已停止（2026-12-13 使用者決定）

正式網站改為 Cloudflare。`vercel.json` 設定 `git.deploymentEnabled: false`：推送到 GitHub 不再觸發 Vercel 建置（Vercel 免費額度已用完）。
Vercel 專案、既有部署、環境變數都保留；需要時可手動部署（`npx vercel --prod`，需使用者確認），或刪除該設定恢復自動建置。

## 回退

Vercel 專案、部署、環境變數都沒有動，Vercel 正式網站照常運作。Cloudflare 有問題時繼續使用 Vercel 網址即可；
要回到 Cloudflare 的前一版：`npx wrangler rollback`。
