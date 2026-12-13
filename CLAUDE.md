# CLAUDE.md — Personal Finance Manager 開發規則

完整規格：`docs/PROJECT_SPEC.md`。Next.js 版本注意事項：`AGENTS.md`（Next.js 16，先讀 `node_modules/next/dist/docs/`）。

## 絕對不可做（未經使用者明確確認）

- Supabase Database Reset、`DROP TABLE`、`TRUNCATE`、刪除使用者資料、清空本機 IndexedDB。
- 修改已執行過的 Migration。結構變更一律新增 Migration。Dexie 結構變更一律新增 `db.version(n+1)`。
- 覆蓋既有環境變數、提交 `.env.local`、在前端使用 Service Role Key。
- 強制覆寫 Git 歷史。
- 部署到 Vercel 正式環境（Preview 也需先告知）。
- 部署到 Cloudflare（`npm run cf:deploy`，2026-12-13 起為正式網站，見 `docs/CLOUDFLARE.md`）。
- 建立新的 Supabase 專案、引入付費服務。

## 架構原則

- **本機優先**：IndexedDB（Dexie）是主要資料來源，不是快取。所有寫入先進本機，再經 `syncQueue` 同步。
- 未登入時財務資料不得上傳。登入不等於開啟同步。
- 刪除一律為軟刪除（`deletedAt` Tombstone），每次修改 `revision + 1`。
- 每個使用者獨立的本機資料庫（`pfm-local` / `pfm-user-<uid>`）。
- Service Worker 只快取網站檔案，永遠不碰 IndexedDB。清除快取 ≠ 清除資料。
- localStorage 只放少量 UI 設定（目前只有主題）。
- 頁面內容在用戶端開啟本機資料庫後才渲染（`AppShell` 的 `ready`）；伺服器只產生靜態殼層。

## 財務計算

- 金額以十進位字串儲存，計算用 `src/lib/money/decimal.ts`（Decimal.js），禁止用 JS 浮點直接算金額。
- 所有計算放在 `src/lib/finance/`，純函式、不依賴 UI，並有單元測試。
- 統一交易＋資金流（entries）模型，規則見 `docs/FINANCIAL_RULES.md`：
  - 轉帳、繳卡費、買賣股票本金、換匯本金 **不計** 收支。
  - 信用卡消費＝支出＋負債增加；退款＝負的支出（沖銷），不是收入。
  - 投資：移動加權平均成本，買入費用資本化，修改歷史交易後重播計算。
- 新增交易類型時，同步更新 `validateEntries` 與測試。

## 程式品質

- 每個階段完成前執行：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build`、`npm run test:e2e`（Playwright，預設用 Edge；其他環境設 `PW_CHANNEL`）。
- 未執行的測試不得標示為 PASS。
- 不留沒有功能的按鈕；尚未完成的功能以「Phase N 加入」清楚標示。

## 手機 UI

- 底部固定五個入口（首頁／記帳／新增／投資／更多），主內容是唯一滾動區。
- 支援 Safe Area（`pt-safe`、`pb-safe`）、深淺色、320–430px 無水平溢出。
- 不使用原生 `alert` / `confirm`；用 `Sheet`、`ConfirmSheet`、`useToast`。
- 金額使用 `<Money>`（等寬數字）。收入用 `text-income`；投資漲跌用 `text-gain` / `text-loss`（依設定紅漲綠跌）。

## 免費資源控制

- 優先讀本機；雲端只做增量同步；不做高頻輪詢。
- 行情只追蹤目前持有的資產，共用快取，失敗時保留最後有效價格（不可變 0）。

## 文件

每完成一個階段更新 `docs/PROGRESS.md` 與相關文件。
