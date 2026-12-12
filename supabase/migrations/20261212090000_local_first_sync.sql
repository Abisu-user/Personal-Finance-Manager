-- =====================================================
-- Migration 002：本機優先雲端同步（Phase 3）
--
-- 原則：不刪除任何資料表、不刪除任何資料列、不修改歷史 Migration。
--   * accounts / categories：只新增欄位、放寬限制，既有資料保留（revision = 1）。
--   * 舊 transactions（單列模型，目前 0 筆）保留不動，App 改用 ledger_transactions。
--   * 新增 tags、ledger_transactions、investment_assets、investment_trades、
--     sync_conflicts、sync_ops 與同步 RPC（sync_push / sync_pull）。
--   * 納入版本控制：遠端直接建立的 protect_account_financial_fields（drift）。
-- =====================================================

-- -----------------------------------------------------
-- 0. 同步游標序列：伺服器單調遞增，不依賴裝置時鐘
-- -----------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.sync_seq AS bigint;
GRANT USAGE ON SEQUENCE public.sync_seq TO authenticated;

CREATE OR REPLACE FUNCTION public.set_server_seq()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.server_seq := nextval('public.sync_seq');
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------
-- 1. Drift 納入版本控制（內容與遠端現有版本相同）
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_account_financial_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (
    NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.opening_balance IS DISTINCT FROM OLD.opening_balance
  )
  AND EXISTS (
    SELECT 1
    FROM public.transactions t
    WHERE t.user_id = OLD.user_id
      AND (t.account_id = OLD.id OR t.transfer_to_account_id = OLD.id)
  )
  THEN
    RAISE EXCEPTION '帳戶已有交易紀錄，不允許修改幣別或開戶初始餘額';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_account_financial_fields_trigger ON public.accounts;
CREATE TRIGGER protect_account_financial_fields_trigger
BEFORE UPDATE ON public.accounts
FOR EACH ROW EXECUTE FUNCTION public.protect_account_financial_fields();

-- -----------------------------------------------------
-- 2. accounts：擴充欄位
-- -----------------------------------------------------
ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_account_type_check;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_account_type_check CHECK (
  account_type IN (
    -- 新類型
    'cash', 'bank', 'credit_card', 'e_wallet', 'stored_value', 'brokerage',
    'foreign_currency', 'other_asset', 'other_liability',
    -- 舊值保留（App 對應：digital_account → bank、other → other_asset）
    'digital_account', 'other'
  )
);

ALTER TABLE public.accounts
  ALTER COLUMN opening_balance TYPE numeric(24,8),
  ADD COLUMN IF NOT EXISTS opening_date date,
  ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT 'wallet',
  ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '#0f7a68',
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS include_in_net_worth boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hidden_on_dashboard boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS credit_card jsonb,
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq');

-- 既有帳戶：期初日期以建立日期（台北時間）補上
UPDATE public.accounts
SET opening_date = (created_at AT TIME ZONE 'Asia/Taipei')::date
WHERE opening_date IS NULL;
ALTER TABLE public.accounts ALTER COLUMN opening_date SET NOT NULL;
ALTER TABLE public.accounts ALTER COLUMN opening_date SET DEFAULT (now() AT TIME ZONE 'Asia/Taipei')::date;

CREATE INDEX IF NOT EXISTS accounts_user_seq_idx ON public.accounts (user_id, server_seq);

-- -----------------------------------------------------
-- 3. categories：擴充欄位
-- -----------------------------------------------------
-- 名稱唯一限制會讓「不同父分類下的同名子分類」及離線同時建立的分類無法同步，
-- 改由 App 端避免重複（首次合併時依名稱／system_key 對應）。
-- handle_new_user 依賴此限制，下方一併更新。
ALTER TABLE public.categories DROP CONSTRAINT IF EXISTS categories_name_unique;

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS parent_id uuid,
  ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS system_key text,
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq');

ALTER TABLE public.categories ALTER COLUMN icon SET DEFAULT 'circle-ellipsis';
ALTER TABLE public.categories ALTER COLUMN color SET DEFAULT '#64748b';

-- 既有預設分類：對應 App 的系統分類代碼
UPDATE public.categories SET system_key = 'expense_other'
  WHERE category_type = 'expense' AND name = '其他支出' AND system_key IS NULL;
UPDATE public.categories SET system_key = 'income_other'
  WHERE category_type = 'income' AND name = '其他收入' AND system_key IS NULL;
UPDATE public.categories SET system_key = 'interest'
  WHERE category_type = 'income' AND name = '利息收入' AND system_key IS NULL;
UPDATE public.categories SET system_key = 'investment_income'
  WHERE category_type = 'income' AND name = '投資收入' AND system_key IS NULL;

CREATE INDEX IF NOT EXISTS categories_user_seq_idx ON public.categories (user_id, server_seq);

-- 新使用者：只建立 profile。預設分類由 App 在本機建立後同步上來，
-- 避免雲端與本機各建一套造成重複。
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    COALESCE(
      NULLIF(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
      NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
      'MyFinance 使用者'
    )
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------
-- 4. 新資料表
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tags (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> ''),
  color text NOT NULL DEFAULT '#64748b',
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq')
);
CREATE INDEX IF NOT EXISTS tags_user_seq_idx ON public.tags (user_id, server_seq);

-- 統一交易＋資金流分錄。分錄以 jsonb 陣列與交易一起儲存，
-- 讓一筆交易的所有分錄在同一個 revision 下原子同步。
CREATE TABLE IF NOT EXISTS public.ledger_transactions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'income', 'expense', 'transfer', 'balance_adjustment', 'card_payment', 'refund',
    'investment_buy', 'investment_sell', 'dividend', 'fx_exchange'
  )),
  title text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL,
  occurred_date date NOT NULL,
  entries jsonb NOT NULL CHECK (jsonb_typeof(entries) = 'array' AND jsonb_array_length(entries) > 0),
  fx_rate numeric(24,12),
  note text NOT NULL DEFAULT '',
  tag_ids uuid[] NOT NULL DEFAULT '{}',
  investment_trade_id uuid,
  recurring_rule_id uuid,
  installment_plan_id uuid,
  refund_of_id uuid,
  external_id text,
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'shortcut', 'import', 'recurring')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq')
);
CREATE INDEX IF NOT EXISTS ledger_transactions_user_seq_idx ON public.ledger_transactions (user_id, server_seq);
CREATE INDEX IF NOT EXISTS ledger_transactions_user_date_idx ON public.ledger_transactions (user_id, occurred_date);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_transactions_external_id_key
  ON public.ledger_transactions (user_id, external_id) WHERE external_id IS NOT NULL;

-- 伺服器端再次驗證分錄（與 App 的 validateEntries 相同規則）
CREATE OR REPLACE FUNCTION public.validate_ledger_entries()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  e jsonb;
  r record;
BEGIN
  FOR e IN SELECT * FROM jsonb_array_elements(NEW.entries) LOOP
    IF e->>'role' NOT IN ('account', 'income', 'expense') THEN
      RAISE EXCEPTION '分錄角色錯誤';
    END IF;
    IF e->>'role' = 'account' AND coalesce(e->>'accountId', '') = '' THEN
      RAISE EXCEPTION '分錄缺少帳戶';
    END IF;
    IF e->>'role' <> 'account' AND coalesce(e->>'categoryId', '') = '' THEN
      RAISE EXCEPTION '分錄缺少分類';
    END IF;
    IF (e->>'currency') !~ '^[A-Z]{3}$' THEN
      RAISE EXCEPTION '分錄幣別格式錯誤';
    END IF;
    PERFORM (e->>'amount')::numeric, (e->>'baseAmount')::numeric;
  END LOOP;

  IF NEW.kind = 'balance_adjustment' THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.entries) x WHERE x->>'role' <> 'account') THEN
      RAISE EXCEPTION '餘額調整不可包含收支分錄';
    END IF;
  ELSIF NEW.kind IN ('income', 'expense', 'refund', 'dividend') THEN
    FOR r IN
      SELECT x->>'currency' AS cur,
             sum(CASE x->>'role'
                   WHEN 'account' THEN (x->>'amount')::numeric
                   WHEN 'income' THEN -(x->>'amount')::numeric
                   ELSE (x->>'amount')::numeric END) AS net
      FROM jsonb_array_elements(NEW.entries) x
      GROUP BY 1
    LOOP
      IF r.net <> 0 THEN RAISE EXCEPTION '% 分錄不平衡', r.cur; END IF;
    END LOOP;
  ELSIF NEW.kind IN ('transfer', 'card_payment') THEN
    IF (
      SELECT sum(CASE x->>'role'
                   WHEN 'account' THEN (x->>'baseAmount')::numeric
                   WHEN 'income' THEN -(x->>'baseAmount')::numeric
                   ELSE (x->>'baseAmount')::numeric END)
      FROM jsonb_array_elements(NEW.entries) x
    ) <> 0 THEN
      RAISE EXCEPTION '轉帳分錄不平衡';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.investment_assets (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  asset_class text NOT NULL CHECK (asset_class IN ('stock', 'etf', 'bond', 'fund', 'currency')),
  symbol text NOT NULL DEFAULT '',
  name text NOT NULL,
  market text NOT NULL DEFAULT 'TW',
  exchange text NOT NULL DEFAULT '',
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_scale integer NOT NULL DEFAULT 2,
  quantity_scale integer NOT NULL DEFAULT 0,
  is_archived boolean NOT NULL DEFAULT false,
  bond jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq')
);
CREATE INDEX IF NOT EXISTS investment_assets_user_seq_idx ON public.investment_assets (user_id, server_seq);

CREATE TABLE IF NOT EXISTS public.investment_trades (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('buy', 'sell', 'dividend', 'interest', 'split', 'stock_dividend', 'return_of_capital')),
  trade_date date NOT NULL,
  trade_time text NOT NULL DEFAULT '00:00:00',
  quantity numeric(28,10) NOT NULL DEFAULT 0,
  price numeric(24,10) NOT NULL DEFAULT 0,
  fee numeric(24,8) NOT NULL DEFAULT 0,
  tax numeric(24,8) NOT NULL DEFAULT 0,
  gross_amount numeric(24,8) NOT NULL DEFAULT 0,
  split_ratio numeric(24,12),
  cash_account_id uuid,
  transaction_id uuid,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  server_seq bigint NOT NULL DEFAULT nextval('public.sync_seq')
);
CREATE INDEX IF NOT EXISTS investment_trades_user_seq_idx ON public.investment_trades (user_id, server_seq);
CREATE INDEX IF NOT EXISTS investment_trades_user_asset_idx ON public.investment_trades (user_id, asset_id, trade_date);

-- 衝突紀錄：兩個版本都保留，可恢復
CREATE TABLE IF NOT EXISTS public.sync_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity text NOT NULL,
  record_id uuid NOT NULL,
  local_payload jsonb NOT NULL,
  remote_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution text
);
CREATE INDEX IF NOT EXISTS sync_conflicts_user_idx ON public.sync_conflicts (user_id, created_at DESC);

-- Idempotency：已處理過的 opId
CREATE TABLE IF NOT EXISTS public.sync_ops (
  op_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity text NOT NULL,
  record_id uuid NOT NULL,
  result jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sync_ops_user_idx ON public.sync_ops (user_id, processed_at);

-- -----------------------------------------------------
-- 5. 觸發器
-- -----------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounts', 'categories', 'tags', 'ledger_transactions', 'investment_assets', 'investment_trades'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_server_seq', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_server_seq()',
      t || '_server_seq', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tags', 'ledger_transactions', 'investment_assets', 'investment_trades'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      t || '_updated_at', t);
  END LOOP;
END;
$$;

DROP TRIGGER IF EXISTS ledger_transactions_validate ON public.ledger_transactions;
CREATE TRIGGER ledger_transactions_validate
BEFORE INSERT OR UPDATE ON public.ledger_transactions
FOR EACH ROW EXECUTE FUNCTION public.validate_ledger_entries();

-- -----------------------------------------------------
-- 6. RLS 與權限
--    一般使用者不能實體刪除（刪除一律寫 deleted_at）；刪除帳號見第 8 節 delete_my_account()。
-- -----------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tags', 'ledger_transactions', 'investment_assets', 'investment_trades', 'sync_conflicts', 'sync_ops'] LOOP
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

-- -----------------------------------------------------
-- 7. 同步 RPC
-- -----------------------------------------------------
-- 數值欄位（numeric、integer、bigint）一律以字串回傳，
-- 避免前端 JSON.parse 轉成浮點數造成金額精度損失。
CREATE OR REPLACE FUNCTION public.sync_numbers_as_text(j jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_object_agg(k, CASE WHEN jsonb_typeof(v) = 'number' THEN to_jsonb(v #>> '{}') ELSE v END), '{}'::jsonb)
  FROM jsonb_each(j) AS e(k, v)
$$;
-- 同一使用者的推送互斥、拉取等待推送完成（advisory lock），
-- 確保拉取時不會有「較小 server_seq 尚未提交」而被游標跳過的資料。
-- 之後伺服器端寫入（例如捷徑 API）也必須取得同一把鎖。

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
  END
$$;

/**
 * p_ops: [{ op_id, entity, base_revision (null=從未同步), row (資料表欄位名稱的 jsonb) }]
 * 回傳每筆：{ op_id, record_id, status: applied|conflict|error, revision, remote, message }
 *   applied：雲端不存在，或雲端 revision = base_revision → 寫入
 *   conflict：雲端已被其他裝置修改 → 不覆蓋，記錄於 sync_conflicts，回傳雲端版本
 *   重送同一 op_id → 回傳第一次的結果（idempotent）
 */
CREATE OR REPLACE FUNCTION public.sync_push(p_ops jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  op jsonb;
  tbl text;
  rid uuid;
  base int;
  row_in jsonb;
  cur record;
  remote jsonb;
  res jsonb;
  results jsonb := '[]'::jsonb;
  cols text;
  prev jsonb;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION '需要登入' USING ERRCODE = '28000';
  END IF;
  IF jsonb_typeof(p_ops) <> 'array' OR jsonb_array_length(p_ops) > 500 THEN
    RAISE EXCEPTION '同步資料格式錯誤或一次超過 500 筆';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('pfm-sync:' || uid::text, 0));

  FOR op IN SELECT * FROM jsonb_array_elements(p_ops) LOOP
    BEGIN
      tbl := public.sync_table_for(op->>'entity');
      IF tbl IS NULL THEN
        RAISE EXCEPTION '不支援的資料類型：%', op->>'entity';
      END IF;
      row_in := (op->'row') || jsonb_build_object('user_id', uid);
      rid := (row_in->>'id')::uuid;
      base := (op->>'base_revision')::int;

      SELECT s.result INTO prev FROM public.sync_ops s WHERE s.op_id = (op->>'op_id')::uuid AND s.user_id = uid;
      IF prev IS NOT NULL THEN
        results := results || jsonb_build_array(prev);
        CONTINUE;
      END IF;

      EXECUTE format('SELECT t.revision, to_jsonb(t) AS j FROM public.%I t WHERE t.id = $1', tbl)
        INTO cur USING rid;

      IF (row_in->>'revision')::int IS NULL OR (row_in->>'revision')::int < 1 THEN
        RAISE EXCEPTION 'revision 必須是正整數';
      END IF;

      IF cur.revision IS NULL OR cur.revision = base THEN
        SELECT string_agg(format('%I = excluded.%I', a.attname, a.attname), ', ')
        INTO cols
        FROM pg_attribute a
        WHERE a.attrelid = ('public.' || tbl)::regclass
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname NOT IN ('id', 'user_id', 'created_at', 'server_seq');
        EXECUTE format(
          'INSERT INTO public.%1$I AS t SELECT * FROM jsonb_populate_record(NULL::public.%1$I, $1)
             ON CONFLICT (id) DO UPDATE SET %2$s
             RETURNING t.revision',
          tbl, cols) USING row_in;
        res := jsonb_build_object('op_id', op->>'op_id', 'record_id', rid, 'status', 'applied',
                                  'revision', (row_in->>'revision')::int);
      ELSE
        remote := public.sync_numbers_as_text(cur.j);
        INSERT INTO public.sync_conflicts (user_id, entity, record_id, local_payload, remote_payload)
        VALUES (uid, op->>'entity', rid, op->'row', remote);
        res := jsonb_build_object('op_id', op->>'op_id', 'record_id', rid, 'status', 'conflict',
                                  'revision', cur.revision, 'remote', remote);
      END IF;

      INSERT INTO public.sync_ops (op_id, user_id, entity, record_id, result)
      VALUES ((op->>'op_id')::uuid, uid, op->>'entity', rid, res);
      results := results || jsonb_build_array(res);
    EXCEPTION WHEN OTHERS THEN
      results := results || jsonb_build_array(jsonb_build_object(
        'op_id', op->>'op_id', 'record_id', op->'row'->>'id', 'status', 'error', 'message', SQLERRM));
    END;
  END LOOP;
  RETURN results;
END;
$$;

/** 增量拉取：回傳 server_seq > p_after 的資料（含已刪除的 tombstone），依 server_seq 排序 */
CREATE OR REPLACE FUNCTION public.sync_pull(p_entity text, p_after bigint, p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  tbl text := public.sync_table_for(p_entity);
  out jsonb;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION '需要登入' USING ERRCODE = '28000';
  END IF;
  IF tbl IS NULL THEN
    RAISE EXCEPTION '不支援的資料類型：%', p_entity;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('pfm-sync:' || uid::text, 0));
  EXECUTE format(
    'SELECT coalesce(jsonb_agg(public.sync_numbers_as_text(to_jsonb(x)) ORDER BY x.server_seq), ''[]''::jsonb) FROM (
       SELECT * FROM public.%I t WHERE t.user_id = $1 AND t.server_seq > $2 ORDER BY t.server_seq LIMIT $3
     ) x', tbl)
    INTO out USING uid, coalesce(p_after, 0), least(greatest(coalesce(p_limit, 500), 1), 1000);
  RETURN out;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_push(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_pull(text, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_push(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_pull(text, bigint, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_table_for(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_numbers_as_text(jsonb) TO authenticated;

-- -----------------------------------------------------
-- 8. 刪除帳號（使用者本人，需登入）
--    刪除 auth.users 列，所有資料表以 ON DELETE CASCADE 一併刪除。
--    以 SECURITY DEFINER 執行，只能刪除 auth.uid() 自己，前端不需要 Service Role Key。
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION '需要登入' USING ERRCODE = '28000';
  END IF;
  DELETE FROM auth.users WHERE id = uid;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;

-- =====================================================
-- END Migration 002
-- =====================================================
