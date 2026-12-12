import { z } from "zod";

/** 前端與未來 API（捷徑、同步）共用的驗證規則 */
export const decimalString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,8})?$/, "請輸入有效的金額");

export const positiveAmount = decimalString.refine((v) => Number(v) > 0, "金額必須大於 0");

export const quickEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["expense", "income"]),
    amount: positiveAmount,
    accountId: z.string().min(1, "請選擇帳戶"),
    categoryId: z.string().min(1, "請選擇分類"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式錯誤"),
    time: z.string().regex(/^\d{2}:\d{2}$/, "時間格式錯誤"),
    title: z.string().max(100, "名稱最多 100 字"),
    note: z.string().max(1000, "備註最多 1000 字"),
  }),
  z.object({
    kind: z.literal("transfer"),
    amount: positiveAmount,
    fromAccountId: z.string().min(1, "請選擇轉出帳戶"),
    toAccountId: z.string().min(1, "請選擇轉入帳戶"),
    amountIn: decimalString.optional(),
    fee: decimalString.optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式錯誤"),
    time: z.string().regex(/^\d{2}:\d{2}$/, "時間格式錯誤"),
    title: z.string().max(100),
    note: z.string().max(1000),
  }),
]);

export type QuickEntry = z.infer<typeof quickEntrySchema>;
