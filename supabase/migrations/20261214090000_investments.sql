-- =====================================================
-- Migration 006：Phase 5 投資管理
-- 只新增欄位與放寬／新增檢查，不修改、不刪除任何資料。
--
--   * recurring_rules：新增 asset_id；kind 允許 'investment_buy'（定期定額買入），
--     定期定額必須指定股票。
--   * investment_assets：新增 manual_price、manual_price_date（手動輸入的最新價格，
--     會同步到其他裝置；價格必須大於 0）。
--   * validate_ledger_entries：與 App 的 validateEntries 一致，
--     買入／賣出股票只能有帳戶分錄且方向正確（本金不計收支）。
-- sync_push／sync_pull 以 jsonb_populate_record／to_jsonb 處理整列，新欄位不需修改函式。
-- =====================================================

ALTER TABLE public.recurring_rules ADD COLUMN IF NOT EXISTS asset_id uuid;

ALTER TABLE public.recurring_rules DROP CONSTRAINT IF EXISTS recurring_rules_kind_check;
ALTER TABLE public.recurring_rules
  ADD CONSTRAINT recurring_rules_kind_check CHECK (kind IN ('income', 'expense', 'transfer', 'investment_buy'));

ALTER TABLE public.recurring_rules DROP CONSTRAINT IF EXISTS recurring_rules_investment_asset_check;
ALTER TABLE public.recurring_rules
  ADD CONSTRAINT recurring_rules_investment_asset_check CHECK (kind <> 'investment_buy' OR asset_id IS NOT NULL);

ALTER TABLE public.investment_assets ADD COLUMN IF NOT EXISTS manual_price numeric(24,10);
ALTER TABLE public.investment_assets ADD COLUMN IF NOT EXISTS manual_price_date date;

ALTER TABLE public.investment_assets DROP CONSTRAINT IF EXISTS investment_assets_manual_price_check;
ALTER TABLE public.investment_assets
  ADD CONSTRAINT investment_assets_manual_price_check CHECK (manual_price IS NULL OR manual_price > 0);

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
  ELSIF NEW.kind IN ('investment_buy', 'investment_sell') THEN
    -- 買賣股票本金只影響現金帳戶，不計收支；方向需正確
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.entries) x WHERE x->>'role' <> 'account') THEN
      RAISE EXCEPTION '買賣股票的本金不可計入收支';
    END IF;
    IF (NEW.kind = 'investment_buy' AND (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(NEW.entries) x) > 0)
       OR (NEW.kind = 'investment_sell' AND (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(NEW.entries) x) < 0) THEN
      RAISE EXCEPTION '投資現金流方向錯誤';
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
