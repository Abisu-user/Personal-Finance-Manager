# Personal Finance Manager

個人記帳、財務管理與投資資產追蹤的 PWA。本機優先（不登入也能完整使用），可選擇登入後同步到 Supabase。

- 介面：繁體中文（台灣）｜主要貨幣：TWD｜時區：Asia/Taipei
- 支援：Windows／macOS 瀏覽器、iPhone Safari 與加入主畫面、Android、平板、離線記帳

## 技術架構

| 層 | 技術 |
|---|---|
| 框架 | Next.js 16（App Router、Cache Components）、React 19、TypeScript |
| 樣式 | Tailwind CSS 4、lucide-react、IBM Plex Sans（數字，自帶字型檔） |
| 本機資料庫 | IndexedDB + Dexie 4 |
| 金額計算 | Decimal.js（十進位字串儲存，對應 PostgreSQL NUMERIC） |
| 驗證 | Zod |
| 雲端（Phase 3） | Supabase Auth、PostgreSQL、RLS |
| PWA | Web App Manifest + 自行實作 Service Worker（`scripts/sw.template.js`） |
| 測試 | Vitest、fake-indexeddb；E2E：Playwright（預設使用電腦已安裝的 Microsoft Edge） |
| 部署 | Vercel |

目錄：

```
src/
  app/                 頁面（首頁、記帳、新增、投資、更多）
  components/          版面、UI 元件、交易元件
  hooks/               讀取本機資料的 hooks（Dexie liveQuery）
  lib/
    domain/types.ts    財務資料模型（本機與雲端共用）
    finance/           計算核心：ledger（收支、餘額、淨資產）、investments（平均成本、損益）
    money/decimal.ts   精確十進位運算與金額格式化
    db/                Dexie 資料庫、預設資料、repository（寫入＋同步佇列）
    validation/        Zod 驗證規則
    supabase/          Supabase client（未設定時為純本機模式）
scripts/               Service Worker 範本與產生腳本
tests/unit/            單元測試
tests/e2e/             E2E 測試（Playwright）
docs/                  規格、計畫、進度、資料庫、財務規則、同步架構、部署
```

## 安裝與本機啟動

需要 Node.js 20.9 以上（建議 22 LTS）。

```bash
cd Personal-Finance-Manager
npm install
npm run dev          # http://localhost:3000
```

其他指令：

```bash
npm run typecheck    # TypeScript 檢查
npm run lint         # ESLint
npm test             # 單元測試
npm run check        # 以上三項
npm run test:e2e     # E2E：自動建置並在 3199 埠啟動，測 320–430px 與桌面寬度
npm run build        # 正式版建置（會產生 public/sw.js）
npm start            # 執行正式版，測試 PWA 與離線
```

Service Worker 只在 `npm run build && npm start` 的正式版啟用，`npm run dev` 不會註冊，避免開發時快取干擾。

### 在 iPhone 上測試

1. 電腦執行 `npm run build && npm start -- -H 0.0.0.0`。
2. iPhone 與電腦連同一個 Wi-Fi，用 Safari 開啟 `http://<電腦 IP>:3000`。
3. 注意：Service Worker 與「加入主畫面」的離線能力需要 HTTPS，區網 HTTP 只能測版面。完整 PWA 測試請用 Vercel Preview（需你同意後才會部署）。

## 環境變數

複製 `.env.example` 為 `.env.local` 並填入。不設定也能以純本機模式使用。詳見 `docs/DEPLOYMENT.md`。

## Supabase 設定

- 專案：`Personal-Finance-Manager`（ref `fkurkaifadhhhzcmzizf`）。設定檔在 `supabase/`，已套用的 Migration 在 `supabase/migrations/`。
- **只在本專案資料夾內**執行 Supabase CLI（家目錄的 `~/supabase` 連到別的專案）：

```bash
npx supabase login
npx supabase link --project-ref fkurkaifadhhhzcmzizf
npx supabase migration list      # 確認本機與遠端一致
```

- 禁止 `supabase db reset` 遠端；結構變更一律新增 Migration。雲端同步於 Phase 3 實作，詳見 `docs/DATABASE_SCHEMA.md`。

## Git 與部署

第一次建立（在專案資料夾執行）：

```bash
git init -b main
git add .
git commit -m "Phase 0-1: 專案基礎架構"
```

推送到 GitHub（先在 GitHub 建立一個**空的** Private Repository，不要勾選 README）：

```bash
git remote add origin https://github.com/<你的帳號>/personal-finance-manager.git
git push -u origin main
```

之後在 Vercel 匯入這個 Repository，每次 push 會自動建立 Preview，正式環境需確認後才 Promote。

## Vercel 部署

見 `docs/DEPLOYMENT.md`。未經確認不部署正式環境。

## 資料安全提醒

純本機模式的資料存在瀏覽器的 IndexedDB。手動清除網站資料、更換裝置或系統清理儲存空間都可能讓資料遺失，請定期備份（備份功能於 Phase 8 加入）。
