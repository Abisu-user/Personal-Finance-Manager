import { categoryChoices } from "@/lib/shortcuts/core";
import { fail, loadContext, ok } from "@/lib/shortcuts/server";

/**
 * GET /api/v1/shortcuts/categories[?type=expense|income]
 * choices：捷徑「從清單中選擇」用的字典（顯示名稱 → 分類 id）；收入分類前面加「收入：」。
 */
export async function GET(request: Request) {
  try {
    const { ctx } = await loadContext(request, "lookup:read");
    const t = new URL(request.url).searchParams.get("type");
    const kind = t === "income" || t === "expense" ? t : undefined;
    const choices = categoryChoices(ctx, kind);
    return ok({ choices, names: Object.keys(choices) });
  } catch (e) {
    return fail(e);
  }
}
