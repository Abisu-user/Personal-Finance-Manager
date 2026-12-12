# 資料庫結構

## 遠端現況（2026-12-12 透過 Supabase MCP 唯讀檢查）

| 項目 | 狀態 |
|---|---|
| 專案 | `Personal-Finance-Manager`（ref `fkurkaifadhhhzcmzizf`，ap-southeast-1，Postgres 17）— **ACTIVE_HEALTHY** |
| Migration | `20261104062503_create_core_finance_tables`（已存入 `supabase/migrations/`，僅供紀錄，不得修改） |
| 既有資料 | 1 位使用者、profiles 1、accounts 3、categories 17、transactions 0 — **必須保留** |
| 電腦上 `~/supabase` | 連到另一個專案 `vnikvpgjwxkrspklmfwz`，與本專案無關，**不要在家目錄執行 supabase 指令** |

### 既有結構摘要

- `profiles`（id → auth.users、display_name、base_currency、timezone）
- `accounts`（user_id、name、account_type ∈ cash/bank/digital_account/e_wallet/brokerage/other、currency、opening_balance numeric(20,6)、is_active、notes）
- `categories`（user_id、category_type ∈ income/expense、name、icon、color、is_system、sort_order；`unique(user_id, category_type, name)`）
- `transactions`（單列模型：transaction_type ∈ income/expense/transfer、account_id、category_id、amount > 0、transfer_to_*；觸發器 `validate_finance_transaction` 檢查幣別與分類類型）
- 觸發器：`set_updated_at`、`handle_new_user`（註冊時建立 profile 與 17 個預設分類）
- RLS：四張表皆啟用，`auth.uid() = user_id`（profiles 為 `= id`）；anon 已撤銷權限

### 結構漂移（Drift）

遠端有 `public.protect_account_financial_fields()` 與 `protect_account_financial_fields_trigger`（accounts BEFORE UPDATE：帳戶已有交易時禁止改幣別與期初餘額），**不在 Migration 紀錄內**（應是直接在 SQL Editor 建立）。Phase 3 的新 Migration 會以 `CREATE OR REPLACE` 正式納入版本控制。

### 與新資料模型的差異（Phase 3 處理方式）

| 差異 | 處理（新 Migration，不刪除、不改寫既有資料） |
|---|---|
| 缺 `revision`、`deleted_at`、增量同步游標 | accounts／categories 新增欄位，既有列 `revision = 1` |
| account_type 缺 credit_card、stored_value、foreign_currency、other_asset、other_liability | 放寬 CHECK（保留舊值 `digital_account`、`other`，App 端對應為 bank／other_asset） |
| accounts 缺圖示、顏色、排序、封存、是否計入淨資產、信用卡設定 | 新增可為 null 或有預設值的欄位 |
| categories 缺 parent_id、is_hidden、is_archived、system_key | 新增欄位；既有 17 個分類以名稱對應 system_key |
| `transactions` 單列模型無法表示退款、繳卡費、手續費、投資、餘額調整 | **新增** `ledger_transactions` + `ledger_entries` 兩張表承接統一交易＋分錄模型。舊 `transactions` 目前 0 筆，保留不刪，標記為停用 |
| 預設分類名稱與本機不同（如「其他支出」vs「其他」、「利息收入」vs「利息」） | 首次登入合併時依名稱對應表合併，不建立重複分類 |

**已處理（2026-12-12，使用者確認後套用 Migration `20261212090000_local_first_sync`）。** 套用後檢查：1 位使用者、3 帳戶（期初餘額不變，期初日期 = 建立日期）、17 分類（其中 4 個補上 system_key）、舊 transactions 0 筆，皆保留。

Migration 002 內容摘要：
- accounts／categories：新增 revision、deleted_at、server_seq 與 App 需要的欄位；放寬 account_type；移除分類名稱唯一限制。
- 新表：tags、ledger_transactions（分錄存 jsonb，伺服器端以 `validate_ledger_entries` 驗證平衡）、investment_assets、investment_trades、sync_conflicts、sync_ops；全部 RLS（只能讀寫自己的資料，不能實體刪除）。
- RPC：`sync_push(p_ops)`（opId 冪等、baseRevision 衝突偵測、每筆獨立錯誤）、`sync_pull(entity, after, limit)`（server_seq 游標、數值以字串回傳）、`delete_my_account()`。
- `handle_new_user` 改為只建立 profile（預設分類由 App 建立後同步）。
- 舊 `transactions` 表保留不用。

Migration 003（`20261212100000_revoke_trigger_function_execute`）：收回 `handle_new_user()` 的 API 執行權限（Supabase 安全建議）。

## 本機資料庫（IndexedDB，Dexie 版本 1）

資料庫名稱：未登入 `pfm-local`；登入後 `pfm-user-<uid>`。

| 資料表 | 主鍵 | 索引 | 說明 |
|---|---|---|---|
| accounts | id | type, sortOrder, updatedAt, deletedAt | 帳戶 |
| categories | id | kind, parentId, sortOrder, updatedAt, systemKey | 收入／支出分類 |
| tags | id | name, updatedAt | 標籤 |
| transactions | id | kind, occurredDate, occurredAt, updatedAt, deletedAt, *tagIds, &externalId, investmentTradeId, createdAt | 交易（entries 內嵌） |
| investmentAssets | id | symbol, assetClass, updatedAt | 投資資產 |
| investmentTrades | id | assetId, tradeDate, [assetId+tradeDate], updatedAt | 投資交易 |
| priceQuotes | id | assetId, date, [assetId+date] | 歷史行情（快取，可重建；Phase 6 存證交所／櫃買中心收盤價，id＝`<assetId>:<日期>`，不同步） |
| fxRates | id | date, [base+quote+date] | 歷史匯率（快取，可重建） |
| settings | id | — | 使用者設定（單列） |
| syncQueue | ++seq | &opId, entity, recordId, status | 待同步佇列（outbox） |
| meta | key | — | 系統旗標（seed 狀態、同步游標；Phase 6 行情下載紀錄 `quotes:month:<assetId>:<月>`、`quotes:checked:<assetId>`） |

所有可同步資料共用欄位：`id (UUID)`、`createdAt`、`updatedAt`、`revision`、`syncedRevision`、`deletedAt`。

## 雲端資料表規劃（Phase 3，以新 Migration 建立）

命名採 snake_case，金額全部 `numeric`（不使用 float）。

```sql
-- 所有表共用
id uuid primary key,
user_id uuid not null references auth.users(id) on delete cascade,
created_at timestamptz not null,
updated_at timestamptz not null,
revision integer not null,
deleted_at timestamptz,
server_seq bigint generated always as identity   -- 增量同步游標（伺服器單調遞增，不依賴裝置時鐘）
```

| 資料表 | 主要欄位 |
|---|---|
| accounts | name, type, currency, opening_balance numeric(20,8), opening_date, icon, color, note, sort_order, include_in_net_worth, is_active, is_archived, hidden_on_dashboard, credit_card jsonb |
| categories | kind, name, parent_id, icon, color, sort_order, is_hidden, is_archived, system_key |
| tags | name, color, is_archived |
| transactions | kind, title, occurred_at timestamptz, occurred_date date, fx_rate numeric(24,12), note, investment_trade_id, recurring_rule_id, installment_plan_id, refund_of_id, external_id, source |
| transaction_entries | transaction_id, line_no, role, account_id, category_id, amount numeric(24,8), currency, base_amount numeric(24,8) |
| transaction_tags | transaction_id, tag_id |
| investment_assets | asset_class, symbol, name, market, exchange, currency, price_scale, quantity_scale, bond jsonb |
| investment_trades | asset_id, type, trade_date, trade_time, quantity numeric(28,10), price numeric(24,10), fee, tax, gross_amount, split_ratio, cash_account_id, transaction_id, note |
| price_quotes | asset_key（市場+代號，跨使用者共用）, date, price, source — 無 user_id，僅伺服器寫入 |
| fx_rates | base, quote, date, rate, source — 共用 |
| api_tokens | name, token_hash, scopes text[], last_used_at, revoked_at |
| sync_conflicts | entity, record_id, local_payload jsonb, remote_payload jsonb, resolved_at |

### 索引

- 每個使用者資料表：`(user_id, server_seq)`（增量拉取）、`(user_id, updated_at)`。
- transactions：`(user_id, occurred_date)`、`unique (user_id, external_id) where external_id is not null`（防重複）。
- transaction_entries：`(transaction_id)`、`(account_id)`。
- investment_trades：`(user_id, asset_id, trade_date)`。
- api_tokens：`unique (token_hash)`。

### RLS

- 所有使用者資料表啟用 RLS：`select/insert/update/delete using (user_id = auth.uid())`，`with check (user_id = auth.uid())`。
- 不提供實體 delete 政策給一般使用者（刪除走 `deleted_at`）；刪除帳號由伺服器以 service role 處理。
- `price_quotes`、`fx_rates`：authenticated 可讀，只有 service role 可寫。
- `api_tokens`：使用者只能讀寫自己的；`token_hash` 只能由伺服器端 Route Handler 比對。

### 同步 RPC

`sync_push(ops jsonb)`：在單一交易中依 `revision` 比對（若雲端 revision ≠ 本機 base revision 則寫入 `sync_conflicts` 而不覆蓋），以 `opId` 做 idempotency。詳見 `SYNC_ARCHITECTURE.md`。


## Migration 004：重複交易與分期（Phase 4，2026-12-12 已套用為 `recurring_installments`）

檔案：`supabase/migrations/20261213090000_recurring_installments.sql`。只新增，不修改、不刪除既有資料。

- 新表 `recurring_rules`（title、kind、amount、account_id、to_account_id、category_id、start_date、end_date、frequency、interval_count、auto_create、is_paused、last_handled_date、note、tag_ids）。
- 新表 `installment_plans`（title、total_amount、periods、fee、first_date、account_id、category_id、generated_periods、status、note）。
- 兩表都有 revision、deleted_at、server_seq、`set_server_seq`／`set_updated_at` 觸發器；RLS 只能讀寫自己的資料、無 DELETE 權限。
- `sync_table_for` 加入 `recurringRules`、`installmentPlans`。
- 附件（照片）只存在裝置，不建雲端資料表、不用 Storage。

本機 Dexie `version(3)`：新增 `recurringRules`、`installmentPlans`、`attachments`；`transactions` 加上 `recurringRuleId`、`installmentPlanId`、`refundOfId` 索引。既有資料不變。

套用前以交易回滾方式試跑：上傳寫入、過期版本衝突、錯誤回報、拉取數值以字串回傳皆正常。套用後檢查：兩表 RLS 開啟、各 3 條政策、2 個觸發器、anon 無讀取權限；既有資料不變（3 帳戶／19 分類／1 交易）。

**部署順序**：必須先套用 Migration 004，再部署 Phase 4 程式；否則已開同步的裝置上傳重複交易／分期時會被伺服器拒絕（顯示在同步中心的失敗項目，資料仍在本機，不會遺失）。


## Migration 005：收回不需要的資料表權限（2026-12-12 已套用為 `revoke_delete_privileges`）

檔案：`supabase/migrations/20261213100000_revoke_delete_privileges.sql`。不修改、不刪除任何資料。

- 所有 public 資料表：收回 anon／authenticated 的 DELETE、TRUNCATE、REFERENCES、TRIGGER（Supabase 預設會給；TRUNCATE 會略過 RLS）。
- accounts、categories、transactions（舊表）的 `*_manage_own`（FOR ALL）政策改為 `*_select_own`、`*_insert_own`、`*_update_own`，條件相同。
- `ALTER DEFAULT PRIVILEGES FOR ROLE postgres`：之後 Migration 建立的新表預設只給 anon／authenticated SELECT、INSERT、UPDATE（各 Migration 仍須明確 GRANT 並啟用 RLS）。
- 試跑（交易回滾）：直接 DELETE／TRUNCATE 被拒、讀取自己的資料、sync_pull、sync_push 修改皆正常。
- 套用後檢查：0 張表有 DELETE／TRUNCATE 權限、0 條 ALL／DELETE 政策、每張表 SELECT／INSERT／UPDATE 完整；資料不變（4 帳戶／19 分類／4 交易／1 重複交易／1 分期）。
- 安全建議剩下兩項，皆為已知且接受：`delete_my_account` 可由登入者執行（刪除自己帳號的功能所需）；外洩密碼檢查未開啟（使用者決定，可能需付費方案）。
- 刪除帳號（`delete_my_account`）未在試跑中實際執行（會真的刪除帳號）；其以 SECURITY DEFINER 與 ON DELETE CASCADE 刪除，不依賴被收回的權限。


## Migration 006：投資管理（Phase 5，2026-12-12 已套用為 `investments`）

檔案：`supabase/migrations/20261214090000_investments.sql`。只新增欄位與檢查，不修改、不刪除資料。

- `recurring_rules`：新增 `asset_id uuid`；`kind` 允許 `investment_buy`；新增檢查「定期定額必須有 asset_id」。
- `investment_assets`：新增 `manual_price numeric(24,10)`（必須 > 0）、`manual_price_date date`。
- `validate_ledger_entries()`：新增 `investment_buy`／`investment_sell` 規則（只能有帳戶分錄、方向正確），與 App 一致。
- `sync_push`／`sync_pull` 以整列 jsonb 處理，不需修改。
- Dexie：不需新版本（新欄位不需索引；`UserSettings.broker` 只存本機）。

**試跑（2026-12-12，交易內執行後強制回滾）**，以使用者身分呼叫 `sync_push`：

| 測試 | 結果 |
|---|---|
| 新增資產（手動價格 205.5） | applied |
| 新增資產（手動價格 0） | error（檢查擋下） |
| 定期定額規則（有 asset_id） | applied |
| 定期定額規則（沒有 asset_id） | error（檢查擋下） |
| `investment_buy` 現金 −4933 | applied |
| `investment_buy` 現金 ＋4933 | error「投資現金流方向錯誤」 |
| `investment_sell` 含收入分錄 | error「買賣股票的本金不可計入收支」 |
| `sync_pull` 回傳 `manual_price`、`asset_id` | 正確 |

回滾後確認：新欄位不存在；資料筆數不變（交易 4、重複交易 1、投資資產 0）。

**部署順序**：先套用 Migration 006，再部署 Phase 5 程式（舊版 App 不會送出新欄位，與新結構相容）。

**套用後檢查（2026-12-12）**：新欄位 `recurring_rules.asset_id`（uuid）、`investment_assets.manual_price`（numeric）、`manual_price_date`（date）存在；
三個檢查（kind、定期定額需股票、價格 > 0）存在；`validate_ledger_entries` 已含投資規則，觸發器 1 個；
資料不變（帳戶 4、交易 4、重複交易 1、投資資產 0）；仍無任何資料表有 DELETE 權限。
安全建議只剩已知兩項（`delete_my_account`、外洩密碼檢查）。

## Migration 007：iPhone 捷徑 API Token（Phase 7，2026-12-13 已套用為 `api_tokens`）

檔案：`supabase/migrations/20261215090000_api_tokens.sql`。只新增資料表與函式，不修改、不刪除既有資料。

| 項目 | 內容 |
|---|---|
| `api_tokens` | id、user_id、name、token_prefix（前 12 字，顯示用）、token_hash（SHA-256，唯一）、scopes、default_account_id、created_at、regenerated_at、last_used_at、revoked_at、速率限制欄位 |
| 權限 | RLS：只能讀自己的；authenticated 只能讀公開欄位（**讀不到 token_hash**）；不能直接新增／修改／刪除 |
| `api_token_create／update／regenerate／revoke` | SECURITY DEFINER，限 authenticated，以 `auth.uid()` 限定本人；最多 10 個有效 Token；預設帳戶必須是自己的 |
| `shortcut_context(token)` | anon 可呼叫：驗證 Token、計入速率限制（每分鐘 30 次）、更新最後使用時間，回傳帳戶與分類 |
| `shortcut_insert(token, tx)` | anon 可呼叫：需「新增記帳」權限；只允許 income／expense／transfer／card_payment；分錄的帳戶、分類必須屬於該使用者；external_id 必填、重送回傳原交易 |

**試跑（2026-12-13，交易內執行後強制回滾）**：Token 格式正確；使用者看得到 1 個 Token、讀不到雜湊、不能直接新增；
context 回傳 4 個帳戶、19 個分類與預設帳戶；錯誤 Token、亂碼皆為 invalid_token；支出新增成功、同 externalId 重送為重複且只有 1 筆；
缺 externalId、投資類型、別人的帳戶、不平衡分錄皆被拒絕；重新產生後舊 Token 失效、新 Token 可用；超過每分鐘 30 次被限制；撤銷後失效。
回滾後確認：資料表與函式皆不存在、捷徑交易 0 筆。

**套用後檢查（2026-12-13）**：資料表與 RLS 存在；authenticated 讀不到 token_hash、不能直接新增；anon 不能讀資料表；
內部函式（雜湊、產生、檢查帳戶）任何角色都不能直接呼叫；Token 管理函式只限 authenticated；捷徑函式 anon 可呼叫（設計如此）。
資料不變（帳戶 4、分類 19、交易 9、Token 0）。安全建議新增的是預期中的「SECURITY DEFINER 函式可被呼叫」警告（函式內驗證 Token 或 auth.uid()）。
