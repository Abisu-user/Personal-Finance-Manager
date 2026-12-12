# 開發進度

最後更新：2026-12-12（Phase 0 + Phase 1；遠端 Supabase 檢查、Git 初始化）

## 已完成

**Phase 0**
- 檢查專案資料夾：`Downloads\網站專案\Personal-Finance-Manager` 為新建立的空資料夾，沒有既有程式、Git、Vercel、`.env.local`。
- 檢查電腦上的 `~/supabase`：連結的是另一個專案（`vnikvpgjwxkrspklmfwz`，動漫／單字相關），與本專案無關，未修改。
- 建立全部文件：README、CLAUDE.md、PROJECT_SPEC、DEVELOPMENT_PLAN、PROGRESS、DATABASE_SCHEMA、FINANCIAL_RULES、SYNC_ARCHITECTURE、SHORTCUTS_GUIDE、DEPLOYMENT、.env.example。
- 免費方案評估（見 `DEPLOYMENT.md`）：維持 Supabase + Vercel。

**Phase 1**
- Next.js 16 + TypeScript + Tailwind 4 專案。
- 財務資料模型（`src/lib/domain/types.ts`）：統一交易＋資金流分錄。
- 計算核心：收支、轉帳、手續費、信用卡、退款、跨幣別、餘額、淨資產、移動加權平均成本、已實現／未實現損益、股息、分割、資本返還。
- Dexie 本機資料庫（每使用者獨立）、預設分類、repository（軟刪除、revision、同步佇列、externalId 防重複）。
- UI：首頁（本月收支、淨資產、帳戶、支出分類、最近交易）、記帳列表（月份切換、類型篩選、搜尋、明細、刪除＋復原）、快速新增（支出／收入／轉帳）、帳戶管理（新增、封存）、外觀設定（深淺色、紅漲綠跌、預設帳戶）。
- PWA：Manifest、圖示、Apple Touch Icon、Service Worker（離線殼層、版本更新提示，不碰 IndexedDB）。

## 開發中
- 無（等待使用者驗收 Phase 1）。

## 尚未開始
- Phase 2–9（見 `DEVELOPMENT_PLAN.md`）。

## 待確認
1. 本機 Git：遠端工具無法寫入 `.git`，需使用者在專案資料夾執行 `git init` 與第一次 commit（指令見 README「Git 與部署」）。
2. GitHub Repository：建立後推送，之後由 Vercel 從 Git 部署。

## 已確認
- 遠端 Supabase：啟用中，既有資料 1 位使用者／3 帳戶／17 分類／0 交易，結構與差異見 `DATABASE_SCHEMA.md`。
- 建立 Git，之後以 Git 連動 Vercel 部署。
- 備份功能維持在 Phase 8，不提前。

## 測試結果（2026-12-12，於開發環境執行）

| 項目 | 結果 |
|---|---|
| TypeScript（`tsc --noEmit`） | PASS |
| ESLint | PASS |
| 單元測試（Vitest，27 項） | PASS |
| Production Build | PASS |
| 瀏覽器操作（Chromium 390px）：建立帳戶、支出、信用卡消費、收入、繳卡費，數字核對 | PASS |
| 水平溢出：320／375／393／430px × 5 頁 | PASS |
| 離線：Service Worker 控制後斷網重新載入、離線新增記帳 | PASS |
| 深色模式 | PASS |
| 實機 iPhone Safari／加入主畫面 | NOT RUN（需 HTTPS 部署） |
| Windows 本機 `npm install` / `npm run dev` | NOT RUN（等使用者執行） |
| E2E 測試納入專案 | NOT RUN（Phase 2） |

## 已知限制
- 交易編輯、分類／標籤管理尚未提供（Phase 2）。
- 外幣帳戶目前只能用於轉帳（換匯）；外幣收支與外幣淨資產需匯率（Phase 6）。
- 餘額每次由全部交易重算，交易量很大時需改為快照（Phase 2）。
- iOS 不保證背景同步，以開啟／回到前景／恢復網路時同步為主（Phase 3）。
- IndexedDB 不保證永久保存；已申請持久化儲存，仍需備份（Phase 8）。
