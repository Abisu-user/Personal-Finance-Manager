import { handleCategories } from "@/lib/shortcuts/handlers";
import { nextShortcutEnv } from "@/lib/shortcuts/server";

/** 規格見 src/lib/shortcuts/handlers.ts 與 docs/SHORTCUTS.md（Cloudflare Worker 共用同一個處理函式） */
export function GET(request: Request) {
  return handleCategories(request, nextShortcutEnv());
}
