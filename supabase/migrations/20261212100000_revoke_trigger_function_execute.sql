-- =====================================================
-- Migration 003：收回觸發器函式的 API 執行權限（安全建議修正）
-- handle_new_user() 只應由 auth.users 的觸發器呼叫，
-- 不應能透過 /rest/v1/rpc/handle_new_user 被 anon 或 authenticated 呼叫。
-- 觸發器本身不受影響（觸發器執行不需要 EXECUTE 權限）。
-- =====================================================
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
