import { buildShortcutTransaction, parseRequest, successMessage, ShortcutError, tokenFromHeader } from "@/lib/shortcuts/core";
import { fail, insertTransaction, loadContext, ok } from "@/lib/shortcuts/server";

/**
 * POST /api/v1/shortcuts/transactions
 * 標頭：Authorization: Bearer <Token>
 * 內容（JSON）：{ amount, categoryId | category, title?, accountId | account?, type?, toAccountId | toAccount?,
 *               date?, time?, note?, externalId }
 * 未指定帳戶時用 Token 的預設帳戶；未指定日期時間用現在（台北）。相同 externalId 重送不會重複記帳。
 */
export async function POST(request: Request) {
  try {
    if (!tokenFromHeader(request.headers.get("authorization"))) throw new ShortcutError("unauthorized");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ShortcutError("invalid_json");
    }
    const req = parseRequest(body, request.headers.get("idempotency-key"));
    const { token, ctx } = await loadContext(request, "transactions:write");
    const tx = buildShortcutTransaction(ctx, req);
    const r = await insertTransaction(token, {
      kind: tx.kind,
      title: tx.title,
      note: tx.note,
      occurredAt: tx.occurredAt,
      occurredDate: tx.occurredDate,
      entries: tx.entries,
      externalId: tx.externalId,
    });
    return ok(
      {
        duplicate: r.duplicate,
        message: successMessage(tx, r.duplicate),
        transaction: { id: r.id, kind: tx.kind, title: tx.title, date: tx.occurredDate, ...tx.summary },
      },
      r.duplicate ? 200 : 201,
    );
  } catch (e) {
    return fail(e);
  }
}
