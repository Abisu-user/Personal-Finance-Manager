import { unstable_rethrow } from "next/navigation";
import type { ShortcutEnv } from "@/lib/shortcuts/handlers";

/** Next.js（Vercel）用的設定：環境變數＋交還框架內部錯誤（建置時的預先渲染中斷） */
export const nextShortcutEnv = (): ShortcutEnv => ({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  rethrow: unstable_rethrow,
});
