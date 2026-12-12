# iPhone 捷徑整合

> 狀態：Phase 7 實作。本文件先記錄設計與平台限制，完成 API 後補上逐步設定教學。

## 目標流程

背面輕點三下 → 執行捷徑 → 依序詢問（收入／支出、金額、分類、帳戶、名稱）→ HTTPS API → 顯示「記帳完成」或錯誤原因。

## API（規劃）

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/v1/shortcuts/transactions` | 新增收入、支出、轉帳 |
| GET | `/api/v1/shortcuts/accounts` | 可用帳戶 |
| GET | `/api/v1/shortcuts/categories` | 可用分類 |

- Header：`Authorization: Bearer <API Token>`
- 每次提交帶 `idempotency_key`（捷徑可用「目前日期」格式化為含毫秒字串，或產生 UUID）；相同 key 重送不會產生第二筆。
- 回應一律 JSON，錯誤包含 `code` 與中文 `message`；`Cache-Control: private, no-store`。

## Token 安全
- 隨機 32 bytes Token，只在建立時顯示一次；資料庫只存 `SHA-256(token + pepper)`。
- 可命名、查看建立與最後使用時間、撤銷、重新產生、設定權限範圍（例如只能新增交易）。
- 速率限制；捷徑不持有 Supabase Service Role Key。

## 平台限制與替代方案

**雲端同步模式**：捷徑 → API → Supabase；App 下次開啟時自動拉取到本機。這是完整背景記帳方案。

**純本機模式**：iPhone 捷徑無法讀寫 Safari／PWA 的 IndexedDB，因此無法在背景直接記帳。最接近的方案：
1. 捷徑詢問資料後，以「打開 URL」開啟 `https://<網站>/add?amount=120&type=expense&category=餐飲&title=午餐`，App 開啟後自動填好並一鍵儲存（或設定自動儲存）。
2. 或捷徑把交易附加到 iCloud Drive 的 JSON 檔，App 內「匯入捷徑暫存」一次匯入。

無網路時，雲端模式的捷徑會明確顯示失敗並提供改用方案 1，不會假裝記帳成功。
