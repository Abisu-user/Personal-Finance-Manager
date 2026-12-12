/** 將 Supabase Auth／RPC 錯誤轉成中文訊息 */
const MESSAGES: [RegExp, string][] = [
  [/invalid login credentials/i, "電子郵件或密碼錯誤"],
  [/email not confirmed/i, "此信箱尚未完成確認，請先點擊確認信中的連結"],
  [/user already registered/i, "此電子郵件已註冊"],
  [/password should be at least/i, "密碼長度不足"],
  [/weak.?password|password is known to be weak/i, "密碼強度不足，請使用更長或更複雜的密碼"],
  [/same.?password|should be different/i, "新密碼不可與舊密碼相同"],
  [/rate limit|too many requests/i, "嘗試次數過多，請稍後再試"],
  [/reauthenticat/i, "需要重新登入後才能變更密碼"],
  [/failed to fetch|network/i, "無法連線到伺服器，請確認網路"],
  [/jwt expired|session.*missing|auth session missing/i, "登入已過期，請重新登入"],
];

export function authErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
  for (const [re, zh] of MESSAGES) if (re.test(msg)) return zh;
  return msg || "發生未知錯誤";
}
