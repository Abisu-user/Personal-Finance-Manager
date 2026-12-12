# 部署與環境設定

> 未經使用者確認，不部署 Vercel 正式環境。

## 環境變數

| 名稱 | 位置 | 說明 |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | 前端＋伺服器 | Supabase 專案 URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 前端＋伺服器 | anon／publishable key，受 RLS 保護 |
| `SUPABASE_SERVICE_ROLE_KEY` | **僅伺服器** | 目前沒有使用（捷徑 API 與刪除帳號都改用資料庫函式）。不可加 `NEXT_PUBLIC_`，不可提交 Git |
| `API_TOKEN_PEPPER` | — | 目前沒有使用（Token 為 256 位元隨機值，只存 SHA-256 雜湊，見 `SHORTCUTS.md`） |

本機：複製 `.env.example` 為 `.env.local`。Vercel：Project Settings → Environment Variables，Production 與 Preview 分開設定。已存在的值不得覆蓋。

## 部署流程（Phase 9，或使用者要求的 Preview）

1. `npm run check && npm run build` 全部通過。
2. 推送到 GitHub 分支 → Vercel 自動建立 **Preview** 部署。
3. 在 iPhone 以 Preview 網址測試 PWA、離線、加入主畫面。
4. 使用者確認後才 Promote 到 Production。
5. Supabase Migration：`npx supabase db push` 前先 `migration list` 確認，**不得 reset**。

## 免費方案評估（2026-12 查詢官方文件）

### Supabase Free
- 每個專案 500 MB 資料庫、1 GB 檔案儲存、5 GB egress、API 請求不限、5 萬 MAU。
- **一週活動量過低會自動暫停**（暫停前會寄信；到 Dashboard 可恢復）。
- 同時最多 2 個啟用中的免費專案（你已有另一個專案 `vnikvpgjwxkrspklmfwz`）。
- 免費方案沒有自動備份 → 本專案以本機備份＋匯出作為保障。
- 容量估算：一筆交易（含 2–4 筆分錄）約 1 KB，500 MB 足夠個人使用數十年。附件預設存本機，雲端同步附件會壓縮並限制大小。

### Vercel Hobby
- 僅限非商業個人使用（本專案符合）。
- 每月 100 萬次 Function 呼叫、Cron 只能每天一次且時間不精確。
- 超過額度需等 30 天，不會自動收費。

### 行情轉接（Phase 6）
- `/api/market/month` 是唯一會連外的伺服器路由，只轉送證交所／櫃買中心的公開收盤資料，不需要任何環境變數或金鑰。
- 用量估計：每位使用者每天每檔持股最多約 1–2 次（已有最新收盤價就不連網）；歷史月份在本機只下載一次（伺服器另有 `use cache` 快取）。
  個人使用遠低於 Vercel Hobby 每月 100 萬次 Function 呼叫。
- 證交所若限制 Vercel 的連線，上市股票會改由瀏覽器直接查詢；上櫃股票則暫時保留最後價格。

### 結論
維持 **Supabase + Vercel**。理由：本機優先架構讓日常操作不消耗雲端資源；同步採增量、行情只追蹤持有資產；兩者都不需信用卡。主要風險是 Supabase 免費專案因不活動被暫停——開啟同步後 App 正常使用即會產生活動；長期不用時，本機資料仍完整，恢復專案即可繼續同步。

替代方案（Cloudflare D1/Workers、Firebase、Neon 等）沒有明顯優勢，且需重寫 Auth 與 RLS，不建議更換。

來源：
- https://supabase.com/pricing
- https://supabase.com/docs/guides/platform/free-project-pausing
- https://vercel.com/docs/plans/hobby
- https://vercel.com/docs/limits
- https://vercel.com/docs/cron-jobs/usage-and-pricing
