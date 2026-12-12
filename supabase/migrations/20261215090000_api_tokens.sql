-- =====================================================
-- Migration 007：Phase 7 iPhone 捷徑（API Token）
-- 只新增資料表與函式，不修改、不刪除任何既有資料。
--
--   * api_tokens：Token 只存 SHA-256 雜湊（不存明文）；使用者只能讀取自己 Token 的公開欄位
--     （名稱、前綴、權限、預設帳戶、建立／最後使用／撤銷時間），看不到雜湊。
--   * api_token_create／update／regenerate／revoke：登入使用者管理自己的 Token；
--     明文 Token 只在建立或重新產生時回傳一次。
--   * shortcut_context／shortcut_insert：捷徑 API（/api/v1/shortcuts/*）以 Token 呼叫，
--     不需要也不使用 Service Role Key。Token 為 256 位元隨機值，無法猜測；
--     每個 Token 每分鐘最多 30 次請求；只能新增收入、支出、轉帳、繳卡費，
--     分錄只能使用該使用者自己的帳戶與分類；external_id 必填，重送不會重複記帳。
-- =====================================================

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 50),
  token_prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY['transactions:write', 'lookup:read'],
  default_account_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  regenerated_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  rate_window_start timestamptz NOT NULL DEFAULT now(),
  rate_count integer NOT NULL DEFAULT 0,
  CONSTRAINT api_tokens_scopes_check CHECK (
    cardinality(scopes) > 0 AND scopes <@ ARRAY['transactions:write', 'lookup:read']
  )
);
CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON public.api_tokens (user_id);

ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, name, token_prefix, scopes, default_account_id, created_at, regenerated_at, last_used_at, revoked_at)
  ON public.api_tokens TO authenticated;
DROP POLICY IF EXISTS api_tokens_select_own ON public.api_tokens;
CREATE POLICY api_tokens_select_own ON public.api_tokens
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- ------------------------------------------------------------------ 共用

CREATE OR REPLACE FUNCTION public.api_token_hash(p_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$ SELECT encode(extensions.digest(p_token, 'sha256'), 'hex') $$;

CREATE OR REPLACE FUNCTION public.api_token_new_secret()
RETURNS text
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$ SELECT 'pfm_' || encode(extensions.gen_random_bytes(32), 'hex') $$;

-- 檢查帳戶屬於使用者且未刪除
CREATE OR REPLACE FUNCTION public.api_token_check_account(p_user uuid, p_account uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_account IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.accounts WHERE id = p_account AND user_id = p_user AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION '找不到預設帳戶（請先開啟雲端同步，讓帳戶上傳到雲端）';
  END IF;
END;
$$;

-- ------------------------------------------------------------------ 使用者管理 Token

CREATE OR REPLACE FUNCTION public.api_token_create(p_name text, p_scopes text[], p_default_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  secret text;
  new_id uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION '請先登入'; END IF;
  IF (SELECT count(*) FROM public.api_tokens WHERE user_id = uid AND revoked_at IS NULL) >= 10 THEN
    RAISE EXCEPTION '最多 10 個有效的 Token，請先撤銷不用的';
  END IF;
  PERFORM public.api_token_check_account(uid, p_default_account_id);
  secret := public.api_token_new_secret();
  INSERT INTO public.api_tokens (user_id, name, token_prefix, token_hash, scopes, default_account_id)
  VALUES (uid, btrim(p_name), left(secret, 12), public.api_token_hash(secret), p_scopes, p_default_account_id)
  RETURNING id INTO new_id;
  RETURN jsonb_build_object('id', new_id, 'token', secret);
END;
$$;

CREATE OR REPLACE FUNCTION public.api_token_update(p_id uuid, p_name text, p_scopes text[], p_default_account_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION '請先登入'; END IF;
  PERFORM public.api_token_check_account(uid, p_default_account_id);
  UPDATE public.api_tokens
     SET name = btrim(p_name), scopes = p_scopes, default_account_id = p_default_account_id
   WHERE id = p_id AND user_id = uid AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '找不到這個 Token，或已撤銷'; END IF;
END;
$$;

-- 重新產生：舊 Token 立即失效，設定不變
CREATE OR REPLACE FUNCTION public.api_token_regenerate(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  secret text := public.api_token_new_secret();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION '請先登入'; END IF;
  UPDATE public.api_tokens
     SET token_prefix = left(secret, 12), token_hash = public.api_token_hash(secret), regenerated_at = now()
   WHERE id = p_id AND user_id = uid AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '找不到這個 Token，或已撤銷'; END IF;
  RETURN jsonb_build_object('id', p_id, 'token', secret);
END;
$$;

CREATE OR REPLACE FUNCTION public.api_token_revoke(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION '請先登入'; END IF;
  UPDATE public.api_tokens SET revoked_at = now() WHERE id = p_id AND user_id = uid AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '找不到這個 Token，或已撤銷'; END IF;
END;
$$;

-- ------------------------------------------------------------------ 捷徑 API

-- 驗證 Token、計入速率限制，回傳可用的帳戶與分類。錯誤以 {"error": 代碼} 回傳。
CREATE OR REPLACE FUNCTION public.shortcut_context(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t public.api_tokens%ROWTYPE;
BEGIN
  IF p_token IS NULL OR p_token !~ '^pfm_[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('error', 'invalid_token');
  END IF;
  SELECT * INTO t FROM public.api_tokens WHERE token_hash = public.api_token_hash(p_token);
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invalid_token'); END IF;
  IF t.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('error', 'revoked_token'); END IF;

  IF now() - t.rate_window_start > interval '1 minute' THEN
    UPDATE public.api_tokens SET rate_window_start = now(), rate_count = 1, last_used_at = now() WHERE id = t.id;
  ELSIF t.rate_count >= 30 THEN
    RETURN jsonb_build_object('error', 'rate_limited');
  ELSE
    UPDATE public.api_tokens SET rate_count = rate_count + 1, last_used_at = now() WHERE id = t.id;
  END IF;

  RETURN jsonb_build_object(
    'tokenId', t.id,
    'scopes', to_jsonb(t.scopes),
    'defaultAccountId', t.default_account_id,
    'accounts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'type', a.account_type, 'currency', a.currency,
        'isActive', a.is_active, 'isArchived', a.is_archived
      ) ORDER BY a.sort_order, a.created_at)
      FROM public.accounts a WHERE a.user_id = t.user_id AND a.deleted_at IS NULL
    ), '[]'::jsonb),
    'categories', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'kind', c.category_type, 'parentId', c.parent_id,
        'isHidden', c.is_hidden, 'isArchived', c.is_archived, 'systemKey', c.system_key
      ) ORDER BY c.sort_order, c.created_at)
      FROM public.categories c WHERE c.user_id = t.user_id AND c.deleted_at IS NULL
    ), '[]'::jsonb)
  );
END;
$$;

-- 新增一筆交易（分錄已由 API 建立；這裡再檢查權限與資料歸屬）。相同 externalId 回傳原交易。
CREATE OR REPLACE FUNCTION public.shortcut_insert(p_token text, p_tx jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t public.api_tokens%ROWTYPE;
  ext text := btrim(coalesce(p_tx->>'externalId', ''));
  existing uuid;
  new_id uuid := gen_random_uuid();
  e jsonb;
BEGIN
  IF p_token IS NULL OR p_token !~ '^pfm_[0-9a-f]{64}$' THEN RETURN jsonb_build_object('error', 'invalid_token'); END IF;
  SELECT * INTO t FROM public.api_tokens WHERE token_hash = public.api_token_hash(p_token) AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invalid_token'); END IF;
  IF NOT ('transactions:write' = ANY (t.scopes)) THEN RETURN jsonb_build_object('error', 'forbidden'); END IF;
  IF ext = '' OR char_length(ext) > 100 THEN RETURN jsonb_build_object('error', 'missing_external_id'); END IF;
  ext := 'shortcut:' || ext;

  SELECT id INTO existing FROM public.ledger_transactions WHERE user_id = t.user_id AND external_id = ext;
  IF FOUND THEN RETURN jsonb_build_object('id', existing, 'duplicate', true); END IF;

  IF coalesce(p_tx->>'kind', '') NOT IN ('income', 'expense', 'transfer', 'card_payment') THEN
    RETURN jsonb_build_object('error', 'invalid_kind');
  END IF;
  IF jsonb_typeof(p_tx->'entries') IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('error', 'invalid_entries'); END IF;
  FOR e IN SELECT * FROM jsonb_array_elements(p_tx->'entries') LOOP
    IF e->>'role' = 'account' AND NOT EXISTS (
      SELECT 1 FROM public.accounts WHERE id = (e->>'accountId')::uuid AND user_id = t.user_id AND deleted_at IS NULL
    ) THEN RETURN jsonb_build_object('error', 'unknown_account'); END IF;
    IF e->>'role' IN ('income', 'expense') AND NOT EXISTS (
      SELECT 1 FROM public.categories WHERE id = (e->>'categoryId')::uuid AND user_id = t.user_id AND deleted_at IS NULL
    ) THEN RETURN jsonb_build_object('error', 'unknown_category'); END IF;
  END LOOP;

  INSERT INTO public.ledger_transactions (
    id, user_id, kind, title, occurred_at, occurred_date, entries, note, external_id, source, revision
  ) VALUES (
    new_id, t.user_id, p_tx->>'kind', left(coalesce(p_tx->>'title', ''), 100),
    (p_tx->>'occurredAt')::timestamptz, (p_tx->>'occurredDate')::date, p_tx->'entries',
    left(coalesce(p_tx->>'note', ''), 500), ext, 'shortcut', 1
  )
  ON CONFLICT (user_id, external_id) WHERE external_id IS NOT NULL DO NOTHING;
  IF NOT FOUND THEN
    SELECT id INTO existing FROM public.ledger_transactions WHERE user_id = t.user_id AND external_id = ext;
    RETURN jsonb_build_object('id', existing, 'duplicate', true);
  END IF;
  RETURN jsonb_build_object('id', new_id, 'duplicate', false);
END;
$$;

-- ------------------------------------------------------------------ 權限
REVOKE EXECUTE ON FUNCTION public.api_token_hash(text), public.api_token_new_secret(),
  public.api_token_check_account(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.api_token_create(text, text[], uuid), public.api_token_update(uuid, text, text[], uuid),
  public.api_token_regenerate(uuid), public.api_token_revoke(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.api_token_create(text, text[], uuid), public.api_token_update(uuid, text, text[], uuid),
  public.api_token_regenerate(uuid), public.api_token_revoke(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.shortcut_context(text), public.shortcut_insert(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.shortcut_context(text), public.shortcut_insert(text, jsonb) TO anon, authenticated;
