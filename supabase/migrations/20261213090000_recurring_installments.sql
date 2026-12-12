-- =====================================================
-- Migration 004：Phase 4 重複交易與分期付款
-- 只新增資料表與更新同步對照函式；不修改、不刪除任何既有資料。
-- 附件（照片）只存在使用者裝置，不上傳雲端。
-- =====================================================

-- 1. 重複交易規則
CREATE TABLE IF NOT EXISTS public.recurring_rules (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  amount numeric(24,8) NOT NULL CHECK (amount > 0),
  account_id uuid NOT NULL,
  to_account_id uuid,
  category_id uuid,
  start_date date NOT NULL,
  end_date date,
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
  interval_count integer NOT NULL DEFAULT 1 CHECK (interval_count BETWEEN 1 AND 999),
  auto_create boolean NOT NULL DEFAULT false,
  is_paused boolean NOT NULL DEFAULT false,
  last_handled_date date,
  note text NOT NULL DEFAULT '',
  tag_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq'),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS recurring_rules_user_seq_idx ON public.recurring_rules (user_id, server_seq);

-- 2. 分期付款計畫
CREATE TABLE IF NOT EXISTS public.installment_plans (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  total_amount numeric(24,8) NOT NULL CHECK (total_amount > 0),
  periods integer NOT NULL CHECK (periods BETWEEN 1 AND 120),
  fee numeric(24,8) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  first_date date NOT NULL,
  account_id uuid NOT NULL,
  category_id uuid NOT NULL,
  generated_periods integer NOT NULL DEFAULT 0 CHECK (generated_periods >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq')
);
CREATE INDEX IF NOT EXISTS installment_plans_user_seq_idx ON public.installment_plans (user_id, server_seq);

-- 3. 觸發器（server_seq 遞增、updated_at）
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recurring_rules', 'installment_plans'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_server_seq', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_server_seq()',
      t || '_server_seq', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      t || '_updated_at', t);
  END LOOP;
END;
$$;

-- 4. RLS：只能讀寫自己的資料；不開放實體刪除（刪除一律寫 deleted_at）
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['recurring_rules', 'installment_plans'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_insert_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id)', t || '_select_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id)', t || '_insert_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)', t || '_update_own', t);
  END LOOP;
END;
$$;

-- 5. 同步對照：加入兩種新資料（其餘不變）
CREATE OR REPLACE FUNCTION public.sync_table_for(p_entity text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_entity
    WHEN 'accounts' THEN 'accounts'
    WHEN 'categories' THEN 'categories'
    WHEN 'tags' THEN 'tags'
    WHEN 'transactions' THEN 'ledger_transactions'
    WHEN 'investmentAssets' THEN 'investment_assets'
    WHEN 'investmentTrades' THEN 'investment_trades'
    WHEN 'recurringRules' THEN 'recurring_rules'
    WHEN 'installmentPlans' THEN 'installment_plans'
  END
$$;
