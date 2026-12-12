# 本機優先與雲端同步架構

## 原則

1. 本機 IndexedDB 是日常操作的資料來源；UI 只讀本機。
2. 每次寫入在同一個 Dexie transaction 中：更新資料（`revision + 1`）＋寫入 `syncQueue`。
3. 未登入、或登入但未開啟同步時，佇列只累積不送出，**財務資料不會離開裝置**。
4. 刪除一律軟刪除（`deletedAt` Tombstone），讓刪除能同步到其他裝置。
5. 衝突以 `revision` 判斷，不依賴裝置時鐘。

## 已實作（Phase 1）

- `SyncableRecord` 欄位：`id`、`createdAt`、`updatedAt`、`revision`、`syncedRevision`、`deletedAt`。
- `syncQueue`（outbox）：`opId`（UUID，同時是雲端 idempotency key）、`entity`、`recordId`、`op`、`revision`、`attempts`、`lastError`、`status`。
- 每使用者獨立資料庫：`pfm-local`、`pfm-user-<uid>`。
- `externalId` 唯一索引：捷徑與匯入重送不會重複建立。

## Phase 3 同步流程

### 推送（push）
1. 觸發：App 開啟、回到前景（`visibilitychange`）、`online` 事件、資料變更後 2 秒 debounce、手動「立即同步」、App 開啟期間每 5 分鐘。
2. 取同一筆資料的最新操作（合併佇列中同一 recordId 的多筆操作），批次（每批 ≤ 200 筆）呼叫 `sync_push`。
3. 每筆帶 `baseRevision`（= 本機的 `syncedRevision`）。伺服器：
   - 雲端不存在 → 新增。
   - 雲端 revision == baseRevision → 套用，revision 設為本機 revision。
   - 否則 → **衝突**：不覆蓋，寫入 `sync_conflicts`，回傳雲端版本。
   - `opId` 已處理過 → 直接回傳成功（idempotent）。
4. 成功：刪除佇列項目，更新 `syncedRevision`。失敗：`attempts + 1`、指數退避，保留資料。

### 拉取（pull）
1. 以 `meta.syncCursor`（上次收到的最大 `server_seq`）查詢 `server_seq > cursor` 的資料，分頁。
2. 對每筆：本機無待同步修改 → 直接套用；本機有待同步修改 → 列入衝突。
3. 更新游標。不重新下載全部資料。

### 衝突處理
- 交易、投資交易、帳戶期初值：**人工確認**。同步中心顯示兩個版本，使用者選擇保留哪一個；未選的版本保存在 `sync_conflicts`，可恢復。
- 低風險欄位（分類顏色、排序、顯示設定）：自動採用 revision 較大者，相同時採用雲端。
- 刪除 vs 修改：視為衝突，由使用者決定。

### 首次登入與合併
本機有資料、雲端也有資料時提供：
- 合併兩邊（UUID 不同的直接合併；同名預設分類依 `systemKey`／名稱對應合併）
- 只保留本機（上傳本機，雲端既有資料標記刪除前先備份）
- 只使用雲端（本機先自動匯出備份檔）
- 每個選項執行前都先建立本機備份。不得以空白雲端覆蓋本機。

純本機資料（`pfm-local`）在使用者選擇後複製到 `pfm-user-<uid>`，原資料庫保留直到使用者確認。

### 登出
- 保留本機資料（預設）／移除此帳號的本機資料／取消。
- 有未同步資料時先提醒。
- 下一個登入帳號開啟自己的資料庫，無法讀取上一個帳號的資料。

## 平台限制
- iOS Safari／PWA 不支援 Background Sync，App 完全關閉後無法同步；以開啟、前景、恢復網路時同步為主。
- iPhone 捷徑無法寫入 PWA 的 IndexedDB（見 `SHORTCUTS_GUIDE.md`）。
