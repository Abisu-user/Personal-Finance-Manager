-- =====================================================
-- 已套用於遠端（2026-11-04），內容取自 supabase_migrations.schema_migrations。
-- 這是歷史紀錄，不得修改或重新執行。結構變更請建立新的 Migration。
-- =====================================================
-- MyFinance Migration 001
-- Core Finance Database
-- =====================================================

-- 1. 通用更新時間函式
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- =====================================================
-- 2. 使用者資料 profiles
-- =====================================================

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,

  display_name text NOT NULL DEFAULT 'MyFinance 使用者',

  base_currency text NOT NULL DEFAULT 'TWD'
    CHECK (base_currency ~ '^[A-Z]{3}$'),

  timezone text NOT NULL DEFAULT 'Asia/Taipei',

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- =====================================================
-- 3. 帳戶資料 accounts
-- =====================================================

CREATE TABLE public.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  name text NOT NULL CHECK (btrim(name) <> ''),

  account_type text NOT NULL
    CHECK (
      account_type IN (
        'cash',
        'bank',
        'digital_account',
        'e_wallet',
        'brokerage',
        'other'
      )
    ),

  currency text NOT NULL DEFAULT 'TWD'
    CHECK (currency ~ '^[A-Z]{3}$'),

  opening_balance numeric(20,6) NOT NULL DEFAULT 0,

  is_active boolean NOT NULL DEFAULT true,

  notes text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT accounts_id_user_unique UNIQUE (id, user_id)
);

CREATE INDEX accounts_user_id_idx
ON public.accounts(user_id);

-- =====================================================
-- 4. 收支分類 categories
-- =====================================================

CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  category_type text NOT NULL
    CHECK (category_type IN ('income', 'expense')),

  name text NOT NULL CHECK (btrim(name) <> ''),

  icon text DEFAULT 'tag',

  color text DEFAULT '#356AE6',

  is_system boolean NOT NULL DEFAULT false,

  sort_order integer NOT NULL DEFAULT 0,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT categories_id_user_unique UNIQUE (id, user_id),

  CONSTRAINT categories_name_unique
    UNIQUE (user_id, category_type, name)
);

CREATE INDEX categories_user_id_idx
ON public.categories(user_id);

-- =====================================================
-- 5. 交易資料 transactions
-- =====================================================

CREATE TABLE public.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  transaction_type text NOT NULL
    CHECK (
      transaction_type IN ('income', 'expense', 'transfer')
    ),

  account_id uuid NOT NULL,

  category_id uuid,

  -- 金額一律記錄正數
  -- 收入／支出的正負由 transaction_type 決定
  amount numeric(20,6) NOT NULL CHECK (amount > 0),

  currency text NOT NULL
    CHECK (currency ~ '^[A-Z]{3}$'),

  -- 轉帳目的帳戶
  transfer_to_account_id uuid,

  -- 目的帳戶實際收到的金額
  transfer_to_amount numeric(20,6),

  -- 目的帳戶貨幣
  transfer_to_currency text,

  -- 目的貨幣數量 / 來源貨幣數量
  transfer_exchange_rate numeric(20,10),

  title text NOT NULL CHECK (btrim(title) <> ''),

  note text,

  occurred_at timestamptz NOT NULL DEFAULT now(),

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- 確認來源帳戶屬於該使用者
  CONSTRAINT transactions_account_fk
    FOREIGN KEY (account_id, user_id)
    REFERENCES public.accounts(id, user_id)
    ON DELETE RESTRICT,

  -- 確認分類屬於該使用者
  CONSTRAINT transactions_category_fk
    FOREIGN KEY (category_id, user_id)
    REFERENCES public.categories(id, user_id)
    ON DELETE RESTRICT,

  -- 確認目的帳戶屬於該使用者
  CONSTRAINT transactions_transfer_account_fk
    FOREIGN KEY (transfer_to_account_id, user_id)
    REFERENCES public.accounts(id, user_id)
    ON DELETE RESTRICT,

  -- 轉帳與一般收入支出必須使用不同欄位規則
  CONSTRAINT transactions_transfer_fields_check CHECK (
    (
      transaction_type IN ('income', 'expense')
      AND transfer_to_account_id IS NULL
      AND transfer_to_amount IS NULL
      AND transfer_to_currency IS NULL
      AND transfer_exchange_rate IS NULL
    )
    OR
    (
      transaction_type = 'transfer'
      AND category_id IS NULL
      AND transfer_to_account_id IS NOT NULL
      AND transfer_to_account_id <> account_id
      AND transfer_to_amount IS NOT NULL
      AND transfer_to_amount > 0
      AND transfer_to_currency IS NOT NULL
      AND (
        currency = transfer_to_currency
        OR (
          transfer_exchange_rate IS NOT NULL
          AND transfer_exchange_rate > 0
        )
      )
    )
  ),

  CONSTRAINT transactions_transfer_currency_check CHECK (
    transfer_to_currency IS NULL
    OR transfer_to_currency ~ '^[A-Z]{3}$'
  )
);

CREATE INDEX transactions_user_date_idx
ON public.transactions(user_id, occurred_at DESC);

CREATE INDEX transactions_account_idx
ON public.transactions(account_id, user_id);

CREATE INDEX transactions_category_idx
ON public.transactions(category_id);

-- =====================================================
-- 6. 交易資料一致性檢查
-- =====================================================

CREATE OR REPLACE FUNCTION public.validate_finance_transaction()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  source_currency text;
  destination_currency text;
  actual_category_type text;
BEGIN

  SELECT a.currency
  INTO source_currency
  FROM public.accounts a
  WHERE a.id = NEW.account_id
    AND a.user_id = NEW.user_id;

  IF source_currency IS NULL THEN
    RAISE EXCEPTION '來源帳戶不存在或不屬於此使用者';
  END IF;

  IF NEW.currency <> source_currency THEN
    RAISE EXCEPTION '交易幣別必須與來源帳戶幣別一致';
  END IF;

  IF NEW.category_id IS NOT NULL THEN

    SELECT c.category_type
    INTO actual_category_type
    FROM public.categories c
    WHERE c.id = NEW.category_id
      AND c.user_id = NEW.user_id;

    IF actual_category_type IS DISTINCT FROM NEW.transaction_type THEN
      RAISE EXCEPTION '交易分類與交易類型不一致';
    END IF;

  END IF;

  IF NEW.transaction_type = 'transfer' THEN

    SELECT a.currency
    INTO destination_currency
    FROM public.accounts a
    WHERE a.id = NEW.transfer_to_account_id
      AND a.user_id = NEW.user_id;

    IF destination_currency IS NULL THEN
      RAISE EXCEPTION '目的帳戶不存在或不屬於此使用者';
    END IF;

    IF NEW.transfer_to_currency <> destination_currency THEN
      RAISE EXCEPTION '轉入貨幣必須與目的帳戶幣別一致';
    END IF;

  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_finance_transaction_trigger
BEFORE INSERT OR UPDATE ON public.transactions
FOR EACH ROW
EXECUTE FUNCTION public.validate_finance_transaction();

-- =====================================================
-- 7. 自動更新 updated_at
-- =====================================================

CREATE TRIGGER profiles_updated_at
BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER accounts_updated_at
BEFORE UPDATE ON public.accounts
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER categories_updated_at
BEFORE UPDATE ON public.categories
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER transactions_updated_at
BEFORE UPDATE ON public.transactions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =====================================================
-- 8. 新使用者自動建立個人資料及預設分類
-- =====================================================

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

  INSERT INTO public.categories
    (user_id, category_type, name, icon, sort_order, is_system)
  VALUES

    (NEW.id, 'income', '薪資', 'wallet', 1, true),
    (NEW.id, 'income', '獎金', 'gift', 2, true),
    (NEW.id, 'income', '兼職', 'briefcase-business', 3, true),
    (NEW.id, 'income', '投資收入', 'trending-up', 4, true),
    (NEW.id, 'income', '利息收入', 'landmark', 5, true),
    (NEW.id, 'income', '其他收入', 'plus-circle', 6, true),

    (NEW.id, 'expense', '餐飲', 'utensils', 1, true),
    (NEW.id, 'expense', '交通', 'car', 2, true),
    (NEW.id, 'expense', '購物', 'shopping-bag', 3, true),
    (NEW.id, 'expense', '娛樂', 'gamepad-2', 4, true),
    (NEW.id, 'expense', '生活用品', 'house', 5, true),
    (NEW.id, 'expense', '房租', 'building', 6, true),
    (NEW.id, 'expense', '水電', 'zap', 7, true),
    (NEW.id, 'expense', '訂閱服務', 'repeat', 8, true),
    (NEW.id, 'expense', '醫療', 'heart-pulse', 9, true),
    (NEW.id, 'expense', '教育', 'graduation-cap', 10, true),
    (NEW.id, 'expense', '其他支出', 'more-horizontal', 11, true)

  ON CONFLICT (user_id, category_type, name) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE TRIGGER myfinance_on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_new_user();

-- =====================================================
-- 9. 為已存在的使用者補建個人資料
-- =====================================================

INSERT INTO public.profiles (id, display_name)
SELECT
  u.id,
  COALESCE(
    NULLIF(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(split_part(COALESCE(u.email, ''), '@', 1), ''),
    'MyFinance 使用者'
  )
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.categories
  (user_id, category_type, name, icon, sort_order, is_system)
SELECT
  u.id,
  d.category_type,
  d.name,
  d.icon,
  d.sort_order,
  true
FROM auth.users u
CROSS JOIN (
  VALUES
    ('income', '薪資', 'wallet', 1),
    ('income', '獎金', 'gift', 2),
    ('income', '兼職', 'briefcase-business', 3),
    ('income', '投資收入', 'trending-up', 4),
    ('income', '利息收入', 'landmark', 5),
    ('income', '其他收入', 'plus-circle', 6),
    ('expense', '餐飲', 'utensils', 1),
    ('expense', '交通', 'car', 2),
    ('expense', '購物', 'shopping-bag', 3),
    ('expense', '娛樂', 'gamepad-2', 4),
    ('expense', '生活用品', 'house', 5),
    ('expense', '房租', 'building', 6),
    ('expense', '水電', 'zap', 7),
    ('expense', '訂閱服務', 'repeat', 8),
    ('expense', '醫療', 'heart-pulse', 9),
    ('expense', '教育', 'graduation-cap', 10),
    ('expense', '其他支出', 'more-horizontal', 11)
) AS d(category_type, name, icon, sort_order)
ON CONFLICT (user_id, category_type, name) DO NOTHING;

-- =====================================================
-- 10. 啟用 RLS
-- =====================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;

-- =====================================================
-- 11. profiles 權限
-- =====================================================

CREATE POLICY "profiles_select_own"
ON public.profiles
FOR SELECT TO authenticated
USING ((SELECT auth.uid()) = id);

CREATE POLICY "profiles_update_own"
ON public.profiles
FOR UPDATE TO authenticated
USING ((SELECT auth.uid()) = id)
WITH CHECK ((SELECT auth.uid()) = id);

-- =====================================================
-- 12. accounts 權限
-- =====================================================

CREATE POLICY "accounts_manage_own"
ON public.accounts
FOR ALL TO authenticated
USING ((SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) = user_id);

-- =====================================================
-- 13. categories 權限
-- =====================================================

CREATE POLICY "categories_manage_own"
ON public.categories
FOR ALL TO authenticated
USING ((SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) = user_id);

-- =====================================================
-- 14. transactions 權限
-- =====================================================

CREATE POLICY "transactions_manage_own"
ON public.transactions
FOR ALL TO authenticated
USING ((SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) = user_id);

-- =====================================================
-- 15. 資料庫權限
-- =====================================================

GRANT USAGE ON SCHEMA public TO authenticated;

GRANT SELECT, UPDATE
ON public.profiles
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON public.accounts, public.categories, public.transactions
TO authenticated;

REVOKE ALL
ON public.profiles, public.accounts, public.categories, public.transactions
FROM anon;

-- =====================================================
-- END Migration 001
-- =====================================================
