# 開發進度

最後更新：2026-12-12（Phase 3 程式完成，Migration 002 已套用）

## 已完成

**Phase 0**
- 檢查專案資料夾、電腦上的 `~/supabase`（連結另一個無關專案，未修改）。
- 建立全部文件、免費方案評估（見 `DEPLOYMENT.md`）：維持 Supabase + Vercel。

**Phase 1**
- Next.js 16 + TypeScript + Tailwind 4；統一交易＋資金流分錄模型；計算核心（收支、轉帳、手續費、信用卡、退款、跨幣別、餘額、淨資產、移動加權平均成本、損益、股息、分割、資本返還）。
- Dexie 本機資料庫（每使用者獨立）、預設分類、repository（軟刪除、revision、同步佇列、externalId 防重複）。
- 首頁、記帳列表、快速新增、帳戶管理、外觀設定；PWA（Manifest、圖示、Service Worker、離線、更新提示）。

**Phase 2 一般記帳**
- 交易：編輯（`/add?edit=<id>`）、複製到今天、複製並修改（`/add?copy=<id>`）、多標籤、子分類選擇。編輯時原本使用的已封存帳戶／已隱藏分類仍會保留，不會被默默換掉。
- 記帳列表：
  - 種類切換（全部／收入／支出／轉帳／投資）、月份切換、**自訂開始與結束日期**。
  - 搜尋：名稱、備註、分類（含父分類名稱）、帳戶、標籤；多個關鍵字需全部符合。
  - 篩選：分類（父分類包含子分類）、帳戶、標籤、幣別、金額區間。
  - 排序：最新日期、最舊日期、金額高→低、金額低→高、建立時間。
  - 批次選取：全選、批次改分類（只改收支種類相符的交易，轉帳／投資略過並回報筆數）、批次刪除＋復原。
  - 大量交易分批渲染（每批 100 筆，捲動到底自動載入）。
- 分類管理（`/more/categories`）：新增、改名、圖示（60 種）、顏色、排序、隱藏、封存、子分類（最多兩層）、使用筆數；已使用的分類不能刪除，可「重新指定」把交易移到其他分類（同一個資料庫交易內完成）後封存；系統分類（手續費、股息等）只能改名或隱藏。
- 標籤管理（`/more/tags`）：新增、改名、顏色、搜尋、封存、刪除（同時從交易移除，交易本身不變）、使用筆數；記帳時可直接輸入新增標籤。
- 帳戶管理：編輯名稱、圖示、顏色、備註、初始餘額與日期、列入淨資產、啟用、首頁隱藏；排序；刪除保護（有交易只能封存）。類型與幣別建立後不可修改。
- 設定：預設支出／收入分類（優先順序：手動選擇 → 預設 → 上次使用）。
- E2E：Playwright 加入專案（`npm run test:e2e`），預設使用電腦已安裝的 Edge，不需下載瀏覽器。

## 開發中

**Phase 3 雲端同步與帳號**（程式與測試完成；Migration 002 已套用；Migration 003 已套用；尚待真實帳號端對端驗收）
- Migration `20261212090000_local_first_sync.sql`（只擴充、不刪資料）：accounts／categories 加 revision、deleted_at、server_seq 等欄位；新表 tags、ledger_transactions、investment_assets、investment_trades、sync_conflicts、sync_ops；RPC `sync_push`（opId 冪等、revision 衝突偵測、分錄伺服器端驗證）、`sync_pull`（server_seq 游標、數值以字串回傳）、`delete_my_account`；drift trigger 納入版本控制。已在遠端以交易回滾方式試跑驗證。
- 同步引擎 `src/lib/sync/`：合併同一筆的佇列項目、每批 200 筆推送、失敗指數退避、增量拉取、衝突（分類／標籤自動以 revision 較大者為準；帳戶／交易／投資由使用者在同步中心選擇）、首次同步合併同名／同 systemKey 預設分類並改寫引用。
- 開啟網站時未登入 → 先顯示登入畫面（登入／註冊／忘記密碼），登入後進入首頁；可選「暫不登入，只在這台裝置使用」（選擇記在 localStorage，登入或登出時清除）。信件落地頁 `/auth/callback` 不需先登入。
- 帳號：登入、註冊（確認信）、忘記密碼、變更密碼、登出（保留／移除本機資料，未同步提醒）、刪除帳號（輸入確認文字）。登入不等於開啟同步。
- 首次登入可把訪客資料（`pfm-local`）匯入帳號資料庫，訪客資料保留。
- 同步中心 `/more/sync`：開關、立即同步、狀態、待上傳、失敗重試、衝突比對。
- 同步時機：開啟、回到前景、恢復網路、變更後 2 秒、每 5 分鐘、手動。
- Dexie `version(2)`：新增 `syncConflicts` 表（既有資料不變）。
- 尚未做：「只保留本機（標記雲端刪除）」選項；真實帳號的端對端同步測試（需先套用 Migration）。

## 尚未開始
- Phase 4–9（見 `DEVELOPMENT_PLAN.md`）。

## 已確認
- 遠端 Supabase：啟用中，既有資料 1 位使用者／3 帳戶／17 分類／0 交易，結構與差異見 `DATABASE_SCHEMA.md`。
- GitHub（`Abisu-user/Personal-Finance-Manager`）與 Vercel 已由使用者設定完成（2026-12-12）。部署仍依規則：Production 需使用者確認。
- 備份功能維持在 Phase 8，不提前。

## 資料庫變更（Phase 2）
- **無結構變更**：Dexie 仍為 version 1（既有的 `tags`、`categories.parentId`、`transactions.*tagIds` 索引已足夠）；Supabase 未變更、未套用任何 Migration。
- 新增的寫入操作（分類／標籤／帳戶管理、批次操作）都遵守軟刪除、`revision + 1`、寫入 `syncQueue`。

## 測試結果（2026-12-12，於 Windows 開發環境執行）

| 項目 | 結果 |
|---|---|
| TypeScript（`tsc --noEmit`） | PASS |
| ESLint | PASS |
| 單元測試（Vitest，50 項；Phase 2 新增 23 項） | PASS |
| Production Build（14 個路由皆為靜態殼層） | PASS |
| E2E（Playwright＋Edge）：新增→編輯→複製→批次刪除與復原→轉帳手續費→標籤搜尋→種類篩選，餘額逐步核對 | PASS |
| E2E：子分類建立、記帳選子分類、已使用分類不可刪、重新指定交易 | PASS |
| E2E：有交易的帳戶不可刪、無交易的可刪 | PASS |
| E2E：320／375／390／393／430px＋1280px × 9 頁＋篩選面板 無水平溢出 | PASS |
| 效能：5 萬筆交易 餘額重算 42ms、收支統計 43ms、搜尋 22ms、金額排序 153ms（Node，Vitest 內量測） | PASS（記錄用） |
| 實機 iPhone Safari／加入主畫面 | NOT RUN（需 HTTPS 部署） |
| 深色模式（Phase 2 新頁面） | NOT RUN（共用既有色彩變數，未逐頁檢查） |

## 已知限制
- 外幣帳戶目前只能用於轉帳（換匯）；外幣收支與外幣淨資產需匯率（Phase 6）。
- 餘額調整（留下調整紀錄）、信用卡帳單、分期、重複交易在 Phase 4。
- 列表的金額區間以「列表顯示金額」比較（支出／收入金額、轉帳本金），不同幣別不換算。
- iOS 不保證背景同步，以開啟／回到前景／恢復網路時同步為主（Phase 3）。
- IndexedDB 不保證永久保存；已申請持久化儲存，仍需備份（Phase 8）。
