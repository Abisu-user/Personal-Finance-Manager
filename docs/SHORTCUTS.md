# iPhone 捷徑與 API（Phase 7）

App 內教學：「更多 → iPhone 捷徑 → 看設定教學」（會顯示本站實際網址，可一鍵複製）。本文件是 API 規格與設計說明。

## 使用方式（2026-12-13 使用者決定）

- 主要捷徑「記帳」：敲背面三下 → 金額 → 分類（清單）→ 名稱 → 送出；帳戶用 Token 的預設帳戶。
- 只做收支捷徑；API 也支援轉帳（`type: "transfer"`），之後需要再加捷徑。
- 沒網路或沒開同步：「離線記帳」捷徑開啟 `/add?quick=1&amount=&title=[&category=]`，在 App 確認後儲存。

## 平台限制（不能做到的事）

- 捷徑無法讀寫 PWA 存在 iPhone 的 IndexedDB，所以背景記帳一定要經過雲端：需要登入並開啟雲端同步，捷徑記的帳在 App 下次同步時出現。
- 「打開 URL」一定用 Safari 開啟。主畫面 App 與 Safari 的網站資料是分開的；兩邊都登入並開同步時才會互通。完全離線又只用主畫面 App 時，只能直接打開 App 記帳。
- 捷徑的「取得 URL 內容」在沒有網路時會直接中止，無法自動改走離線流程，需使用者改執行「離線記帳」捷徑。

## API

所有回應：`Content-Type: application/json`、`Cache-Control: no-store`、`X-API-Version: 1`。
成功：`{ "ok": true, "message": "…", … }`；失敗：`{ "ok": false, "error": { "code", "message" }, "message": "…" }`（message 為中文，可直接顯示）。

驗證：`Authorization: Bearer pfm_<64 位十六進位>`。

### `GET /api/v1/shortcuts/categories[?type=expense|income]`（權限：讀取帳戶與分類）
`choices`：顯示名稱 → 分類 id；`names`：顯示名稱陣列（給「從列表中選擇」）。
子分類顯示為「父／子」；未指定 type 時收入分類加「收入：」前綴。不列出隱藏、封存、手續費／股息／利息等系統分類。

### `GET /api/v1/shortcuts/accounts`（權限：讀取帳戶與分類）
`choices`、`names`、`defaultAccount`。只列出啟用且未封存的帳戶。

### `POST /api/v1/shortcuts/transactions`（權限：新增記帳）

| 欄位 | 必填 | 說明 |
|---|---|---|
| `amount` | 是 | 數字或字串，> 0，最多 2 位小數；允許千分位與 `$` |
| `externalId` | 是 | 防重複（最多 100 字）；也可用 `Idempotency-Key` 標頭 |
| `categoryId` 或 `category` | 收支必填 | `category` 可為名稱、「父／子」、「收入：名稱」 |
| `type` | 否 | `expense`／`income`／`transfer`；收支省略時由分類決定 |
| `accountId` 或 `account` | 否 | 省略時用 Token 的預設帳戶；轉帳時為轉出帳戶 |
| `toAccountId` 或 `toAccount` | 轉帳必填 | 轉入是信用卡時記為繳卡費；只支援同幣別 |
| `title` | 否 | 預設為分類名稱 |
| `note` | 否 | 最多 500 字 |
| `date`、`time` | 否 | `YYYY-MM-DD`、`HH:mm`；預設現在（台北時間） |

回應 201（新增）或 200（相同 externalId 已記過，`duplicate: true`，不會重複記帳）。
錯誤代碼：`unauthorized`、`invalid_token`、`revoked_token`（401）、`forbidden`（403）、`rate_limited`（429）、
`invalid_json`、`invalid_request`、`missing_external_id`、`invalid_amount`、`unknown_category`、`ambiguous_category`、
`unknown_account`、`no_default_account`、`invalid_kind`、`invalid_date`（400）、`unavailable`（503）、`server_error`（500）。

## 安全設計

- Token：`pfm_` ＋ 32 bytes 隨機（256 位元），資料庫只存 SHA-256 雜湊；明文只在建立／重新產生時顯示一次。
  高熵隨機 Token 不需要 pepper，因此不使用 `API_TOKEN_PEPPER`。
- **不使用 Service Role Key**：API 以 anon key 呼叫資料庫函式 `shortcut_context`、`shortcut_insert`（SECURITY DEFINER），
  函式內驗證 Token、權限範圍、速率限制（每個 Token 每分鐘 30 次）、帳戶與分類歸屬；分錄另由既有觸發器驗證。
- 只能新增收入、支出、轉帳、繳卡費；不能讀取交易、不能修改或刪除。
- 每位使用者最多 10 個有效 Token；可撤銷（立即失效、不可復原）、重新產生（舊 Token 立即失效）。
- 捷徑建立的交易：`source = 'shortcut'`、`external_id = 'shortcut:<externalId>'`，由同步拉回本機。
