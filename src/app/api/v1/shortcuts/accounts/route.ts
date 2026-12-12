import { accountChoices } from "@/lib/shortcuts/core";
import { fail, loadContext, ok } from "@/lib/shortcuts/server";

/** GET /api/v1/shortcuts/accounts：可用帳戶（名稱 → id）與預設帳戶 */
export async function GET(request: Request) {
  try {
    const { ctx } = await loadContext(request, "lookup:read");
    const choices = accountChoices(ctx);
    const def = ctx.accounts.find((a) => a.id === ctx.defaultAccountId);
    return ok({ choices, names: Object.keys(choices), defaultAccount: def ? { id: def.id, name: def.name } : null });
  } catch (e) {
    return fail(e);
  }
}
