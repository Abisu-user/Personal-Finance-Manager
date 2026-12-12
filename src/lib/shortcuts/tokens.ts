import type { SupabaseClient } from "@supabase/supabase-js";

/** API Token 管理（登入使用者，透過 Supabase 函式；明文 Token 只在建立／重新產生時回傳一次） */
export type Scope = "transactions:write" | "lookup:read";

export const SCOPE_LABEL: Record<Scope, string> = {
  "transactions:write": "新增記帳",
  "lookup:read": "讀取帳戶與分類清單",
};

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  scopes: Scope[];
  default_account_id: string | null;
  created_at: string;
  regenerated_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

function msg(e: { message?: string } | null, fallback: string): Error {
  const m = e?.message ?? "";
  // 資料庫自訂錯誤是中文；網路或其他錯誤顯示通用訊息
  return new Error(/[\u4e00-\u9fff]/.test(m) ? m : fallback);
}

export async function listTokens(cloud: SupabaseClient): Promise<ApiToken[]> {
  const { data, error } = await cloud
    .from("api_tokens")
    .select("id, name, token_prefix, scopes, default_account_id, created_at, regenerated_at, last_used_at, revoked_at")
    .order("created_at", { ascending: true });
  if (error) throw msg(error, "無法讀取 Token，請確認網路連線");
  return (data ?? []) as ApiToken[];
}

export async function createToken(cloud: SupabaseClient, name: string, scopes: Scope[], defaultAccountId: string | null) {
  const { data, error } = await cloud.rpc("api_token_create", { p_name: name, p_scopes: scopes, p_default_account_id: defaultAccountId });
  if (error) throw msg(error, "建立失敗，請確認網路連線");
  return data as { id: string; token: string };
}

export async function updateToken(cloud: SupabaseClient, id: string, name: string, scopes: Scope[], defaultAccountId: string | null) {
  const { error } = await cloud.rpc("api_token_update", { p_id: id, p_name: name, p_scopes: scopes, p_default_account_id: defaultAccountId });
  if (error) throw msg(error, "儲存失敗，請確認網路連線");
}

export async function regenerateToken(cloud: SupabaseClient, id: string) {
  const { data, error } = await cloud.rpc("api_token_regenerate", { p_id: id });
  if (error) throw msg(error, "重新產生失敗，請確認網路連線");
  return data as { id: string; token: string };
}

export async function revokeToken(cloud: SupabaseClient, id: string) {
  const { error } = await cloud.rpc("api_token_revoke", { p_id: id });
  if (error) throw msg(error, "撤銷失敗，請確認網路連線");
}
