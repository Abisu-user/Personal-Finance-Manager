-- =====================================================
-- Migration 005：收回不需要的資料表權限（安全強化）
-- 不修改、不刪除任何資料。
--
-- 背景：Supabase 預設讓 anon／authenticated 對 public 新資料表擁有全部權限
-- （含 DELETE、TRUNCATE、REFERENCES、TRIGGER）。本 App 的刪除一律為軟刪除
-- （寫 deleted_at），前端只透過 sync_push／sync_pull／delete_my_account 存取雲端，
-- 不需要實體刪除。實體刪除會讓其他裝置收不到刪除（沒有 tombstone），
-- TRUNCATE 更會略過 RLS，因此一併收回。
-- 刪除帳號（delete_my_account，SECURITY DEFINER）以 ON DELETE CASCADE 刪除，不受影響。
-- =====================================================

-- 1. 既有資料表：收回 DELETE、TRUNCATE、REFERENCES、TRIGGER
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM anon, authenticated', t);
  END LOOP;
END;
$$;

-- 2. 舊表的「FOR ALL」政策（2026-11-04 建立）也允許實體刪除：
--    換成只允許讀取、新增、修改自己資料的三條政策（條件與原本相同）。
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounts', 'categories', 'transactions'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_manage_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_insert_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id)', t || '_select_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id)', t || '_insert_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)', t || '_update_own', t);
  END LOOP;
END;
$$;

-- 3. 之後由 postgres（Migration）建立的新資料表，預設不再給 anon／authenticated 這些權限。
--    （SELECT／INSERT／UPDATE 仍由各 Migration 明確 GRANT。）
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;
