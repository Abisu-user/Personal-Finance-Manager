/**
 * 一般記帳計算核心：交易建立、驗證、帳戶餘額、收支統計、淨資產。
 * 純函式，不依賴 UI 或資料庫，方便測試。規則說明見 docs/FINANCIAL_RULES.md。
 */
import type {
  Account,
  CurrencyCode,
  DecimalString,
  Transaction,
  TransactionEntry,
  TransactionKind,
} from "@/lib/domain/types";
import { LIABILITY_ACCOUNT_TYPES } from "@/lib/domain/types";
import { D, Dec, ZERO, dec, toStr } from "@/lib/money/decimal";

export class LedgerError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

// ------------------------------------------------------------------ 建立分錄

interface MoneyInput {
  amount: DecimalString;
  currency: CurrencyCode;
  /** 1 單位 currency 換算為主要貨幣的匯率；主要貨幣本身為 "1" */
  baseRate?: DecimalString;
}

function entry(
  role: TransactionEntry["role"],
  accountId: string | null,
  categoryId: string | null,
  amount: Dec,
  currency: CurrencyCode,
  baseRate: DecimalString = "1",
): TransactionEntry {
  return {
    role,
    accountId,
    categoryId,
    amount: toStr(amount),
    currency,
    baseAmount: toStr(amount.times(dec(baseRate))),
  };
}

function positive(amount: DecimalString, field = "金額"): Dec {
  const d = dec(amount);
  if (!d.isFinite() || d.lte(0)) throw new LedgerError("invalid_amount", `${field}必須大於 0`);
  return d;
}

/** 支出：帳戶減少、計入支出。信用卡帳戶減少＝負債增加。 */
export function buildExpenseEntries(
  p: MoneyInput & { accountId: string; categoryId: string },
): TransactionEntry[] {
  const a = positive(p.amount);
  return [
    entry("account", p.accountId, null, a.neg(), p.currency, p.baseRate),
    entry("expense", null, p.categoryId, a, p.currency, p.baseRate),
  ];
}

/** 收入：帳戶增加、計入收入。 */
export function buildIncomeEntries(
  p: MoneyInput & { accountId: string; categoryId: string },
): TransactionEntry[] {
  const a = positive(p.amount);
  return [
    entry("account", p.accountId, null, a, p.currency, p.baseRate),
    entry("income", null, p.categoryId, a, p.currency, p.baseRate),
  ];
}

/**
 * 轉帳（含跨幣別與手續費）。本金不計收支；手續費由轉出帳戶支付並計為支出。
 * 繳信用卡費同樣使用此函式（kind = card_payment）。
 */
export function buildTransferEntries(p: {
  fromAccountId: string;
  toAccountId: string;
  amountOut: DecimalString;
  currencyOut: CurrencyCode;
  amountIn?: DecimalString; // 同幣別可省略
  currencyIn?: CurrencyCode;
  baseRateOut?: DecimalString;
  baseRateIn?: DecimalString;
  fee?: DecimalString;
  feeCategoryId?: string | null;
}): TransactionEntry[] {
  if (p.fromAccountId === p.toAccountId)
    throw new LedgerError("same_account", "轉出與轉入帳戶不能相同");
  const out = positive(p.amountOut, "轉出金額");
  const currencyIn = p.currencyIn ?? p.currencyOut;
  const inAmt = p.amountIn !== undefined ? positive(p.amountIn, "轉入金額") : out;
  if (currencyIn === p.currencyOut && !inAmt.eq(out))
    throw new LedgerError("amount_mismatch", "同幣別轉帳的轉出與轉入金額必須相同；差額請記為手續費");
  const baseRateOut = p.baseRateOut ?? "1";
  // 轉入端的主幣金額沿用轉出端，確保本金在主幣口徑下不產生收支
  const outBase = out.times(dec(baseRateOut));
  const entries: TransactionEntry[] = [
    entry("account", p.fromAccountId, null, out.neg(), p.currencyOut, baseRateOut),
    {
      role: "account",
      accountId: p.toAccountId,
      categoryId: null,
      amount: toStr(inAmt),
      currency: currencyIn,
      baseAmount: toStr(outBase),
    },
  ];
  const fee = dec(p.fee);
  if (fee.lt(0)) throw new LedgerError("invalid_fee", "手續費不可為負數");
  if (fee.gt(0)) {
    if (!p.feeCategoryId) throw new LedgerError("fee_category", "手續費需要指定支出分類");
    entries.push(
      entry("account", p.fromAccountId, null, fee.neg(), p.currencyOut, baseRateOut),
      entry("expense", null, p.feeCategoryId, fee, p.currencyOut, baseRateOut),
    );
  }
  return entries;
}

/** 退款：沖銷原支出分類（負的支出），帳戶（或信用卡負債）回補。 */
export function buildRefundEntries(
  p: MoneyInput & { accountId: string; categoryId: string },
): TransactionEntry[] {
  const a = positive(p.amount);
  return [
    entry("account", p.accountId, null, a, p.currency, p.baseRate),
    entry("expense", null, p.categoryId, a.neg(), p.currency, p.baseRate),
  ];
}

/** 原支出扣除已退款（未刪除）後還可以退的金額 */
export function refundableAmount(original: Transaction, refunds: Transaction[]): Dec {
  const spent = original.entries.filter((e) => e.role === "expense").reduce((s, e) => s.plus(dec(e.amount)), ZERO);
  const refunded = refunds
    .filter((r) => !r.deletedAt && r.refundOfId === original.id)
    .flatMap((r) => r.entries.filter((e) => e.role === "expense"))
    .reduce((s, e) => s.minus(dec(e.amount)), ZERO);
  const left = spent.minus(refunded);
  return left.isNegative() ? ZERO : left;
}

/**
 * 餘額調整：只影響帳戶，不計入收支，但會留下紀錄。
 * delta 為「資產增加為正」。
 */
export function buildAdjustmentEntries(p: MoneyInput & { accountId: string }): TransactionEntry[] {
  const d = dec(p.amount);
  if (d.isZero()) throw new LedgerError("invalid_amount", "調整金額不可為 0");
  return [entry("account", p.accountId, null, d, p.currency, p.baseRate)];
}

/**
 * 投資買入／賣出：只有現金帳戶分錄，不計收支（資產轉換）。
 * delta：資產口徑，買入為負（現金減少）、賣出為正（現金增加）。
 * 已實現損益只在投資頁呈現，不寫成收入，避免與本金混在一起。
 */
export function buildInvestmentCashEntries(p: MoneyInput & { accountId: string; direction: "out" | "in" }): TransactionEntry[] {
  const a = dec(p.amount);
  if (!a.isFinite() || a.lt(0)) throw new LedgerError("invalid_amount", "金額不可為負數");
  return [entry("account", p.accountId, null, p.direction === "out" ? a.neg() : a, p.currency, p.baseRate)];
}

// ------------------------------------------------------------------ 驗證

const PNL_KINDS: ReadonlySet<TransactionKind> = new Set(["income", "expense", "refund", "dividend"]);

/**
 * 驗證交易分錄的會計一致性：
 * 1. 每個 account 分錄都要有 accountId；income/expense 分錄都要有 categoryId。
 * 2. 收入、支出、退款、股息：同幣別下 Σaccount = Σincome − Σexpense。
 * 3. 轉帳類（transfer / card_payment）：Σaccount = Σincome − Σexpense 於「主幣口徑」成立，
 *    確保本金不被計入收支。
 */
export function validateEntries(kind: TransactionKind, entries: TransactionEntry[]): void {
  if (entries.length === 0) throw new LedgerError("empty", "交易至少需要一筆分錄");
  for (const e of entries) {
    if (e.role === "account" && !e.accountId) throw new LedgerError("missing_account", "缺少帳戶");
    if (e.role !== "account" && !e.categoryId) throw new LedgerError("missing_category", "缺少分類");
    if (!dec(e.amount).isFinite()) throw new LedgerError("invalid_amount", "金額格式錯誤");
  }
  if (kind === "balance_adjustment") {
    if (entries.some((e) => e.role !== "account"))
      throw new LedgerError("adjustment_pnl", "餘額調整不可包含收支分錄");
    return;
  }
  if (kind === "investment_buy" || kind === "investment_sell") {
    if (entries.some((e) => e.role !== "account"))
      throw new LedgerError("investment_pnl", "買賣股票的本金不可計入收支");
    const total = entries.reduce((s, e) => s.plus(dec(e.amount)), ZERO);
    if (kind === "investment_buy" ? total.gt(0) : total.lt(0))
      throw new LedgerError("investment_direction", kind === "investment_buy" ? "買入應減少現金" : "賣出應增加現金");
    return;
  }
  const byCurrency = new Map<string, Dec>();
  let baseNet = ZERO;
  for (const e of entries) {
    const sign = e.role === "expense" ? -1 : 1;
    const flow = e.role === "account" ? dec(e.amount) : dec(e.amount).times(sign).neg();
    byCurrency.set(e.currency, (byCurrency.get(e.currency) ?? ZERO).plus(flow));
    baseNet = baseNet.plus(e.role === "account" ? dec(e.baseAmount) : dec(e.baseAmount).times(sign).neg());
  }
  if (PNL_KINDS.has(kind)) {
    for (const [cur, net] of byCurrency)
      if (!net.isZero()) throw new LedgerError("unbalanced", `${cur} 分錄不平衡`);
  } else if (kind === "transfer" || kind === "card_payment") {
    if (!baseNet.isZero()) throw new LedgerError("unbalanced", "轉帳分錄不平衡");
  }
}

// ------------------------------------------------------------------ 餘額

export function isLiability(account: Pick<Account, "type">): boolean {
  return LIABILITY_ACCOUNT_TYPES.has(account.type);
}

/** 帳戶的「資產口徑」期初值：負債帳戶以負數表示 */
function signedOpening(account: Account): Dec {
  const o = dec(account.openingBalance);
  return isLiability(account) ? o.neg() : o;
}

/**
 * 計算每個帳戶目前的資產口徑餘額（帳戶幣別）。
 * 負債帳戶回傳負數；顯示「欠款」時請取絕對值。已刪除交易不計。
 */
export function computeAccountBalances(
  accounts: Account[],
  transactions: Transaction[],
): Map<string, Dec> {
  const balances = new Map<string, Dec>();
  for (const a of accounts) if (!a.deletedAt) balances.set(a.id, signedOpening(a));
  for (const t of transactions) {
    if (t.deletedAt) continue;
    for (const e of t.entries) {
      if (e.role !== "account" || !e.accountId) continue;
      const current = balances.get(e.accountId);
      if (current === undefined) continue;
      balances.set(e.accountId, current.plus(dec(e.amount)));
    }
  }
  return balances;
}

export interface NetWorth {
  totalAssets: Dec;
  totalLiabilities: Dec; // 正數
  netWorth: Dec;
  missingRates: CurrencyCode[];
}

/**
 * 淨資產＝總資產−總負債（主要貨幣）。
 * rates：幣別 → 1 單位換算主要貨幣的匯率。缺匯率的帳戶不計入並回報。
 */
export function computeNetWorth(
  accounts: Account[],
  balances: Map<string, Dec>,
  rates: Record<CurrencyCode, DecimalString>,
  baseCurrency = "TWD",
): NetWorth {
  let assets = ZERO;
  let liabilities = ZERO;
  const missing = new Set<string>();
  for (const a of accounts) {
    if (a.deletedAt || !a.includeInNetWorth) continue;
    const bal = balances.get(a.id) ?? ZERO;
    const rate = a.currency === baseCurrency ? "1" : rates[a.currency];
    if (!rate) {
      missing.add(a.currency);
      continue;
    }
    const v = bal.times(dec(rate));
    if (isLiability(a)) liabilities = liabilities.plus(v.neg());
    else assets = assets.plus(v);
  }
  return {
    totalAssets: assets,
    totalLiabilities: liabilities,
    netWorth: assets.minus(liabilities),
    missingRates: [...missing],
  };
}

// ------------------------------------------------------------------ 收支統計

export interface PeriodSummary {
  income: Dec;
  expense: Dec;
  net: Dec;
  byCategory: Map<string, { kind: "income" | "expense"; amount: Dec }>;
}

/** 依 occurredDate（含起訖）統計主幣收支。轉帳、投資本金不會出現在這裡。 */
export function summarizePeriod(
  transactions: Transaction[],
  from: string,
  to: string,
): PeriodSummary {
  let income = ZERO;
  let expense = ZERO;
  const byCategory: PeriodSummary["byCategory"] = new Map();
  for (const t of transactions) {
    if (t.deletedAt || t.occurredDate < from || t.occurredDate > to) continue;
    for (const e of t.entries) {
      if (e.role === "account" || !e.categoryId) continue;
      const amt = dec(e.baseAmount);
      if (e.role === "income") income = income.plus(amt);
      else expense = expense.plus(amt);
      const prev = byCategory.get(e.categoryId);
      byCategory.set(e.categoryId, {
        kind: e.role,
        amount: (prev?.amount ?? ZERO).plus(amt),
      });
    }
  }
  return { income, expense, net: income.minus(expense), byCategory };
}

/** 交易在列表中顯示的主金額（正數）與方向 */
export function displayAmount(t: Transaction): { amount: Dec; direction: "in" | "out" | "neutral" } {
  const pnl = t.entries.filter((e) => e.role !== "account");
  if (t.kind === "income" || t.kind === "dividend") {
    return { amount: D.sum(ZERO, ...pnl.filter((e) => e.role === "income").map((e) => dec(e.amount))), direction: "in" };
  }
  if (t.kind === "expense") {
    return { amount: D.sum(ZERO, ...pnl.filter((e) => e.role === "expense").map((e) => dec(e.amount))), direction: "out" };
  }
  if (t.kind === "refund") {
    return { amount: D.sum(ZERO, ...pnl.map((e) => dec(e.amount).abs())), direction: "in" };
  }
  const firstOut = t.entries.find((e) => e.role === "account" && dec(e.amount).isNegative());
  const first = firstOut ?? t.entries[0];
  return { amount: dec(first?.amount).abs(), direction: "neutral" };
}

// ------------------------------------------------------------------ 改分類

/** 可以直接改分類的交易種類與對應的分類種類 */
export const RECATEGORIZABLE: Partial<Record<TransactionKind, "income" | "expense">> = {
  income: "income",
  expense: "expense",
  refund: "expense",
};

/**
 * 改分類：只替換收支分錄的 categoryId，金額與帳戶分錄不變。
 * 轉帳手續費、投資交易等不適用，會丟出錯誤。
 */
export function recategorizeEntries(
  t: Pick<Transaction, "kind" | "entries">,
  categoryId: string,
  categoryKind: "income" | "expense",
): TransactionEntry[] {
  const expected = RECATEGORIZABLE[t.kind];
  if (!expected) throw new LedgerError("not_recategorizable", "這類交易不能直接改分類");
  if (expected !== categoryKind)
    throw new LedgerError("category_kind", expected === "income" ? "請選擇收入分類" : "請選擇支出分類");
  return t.entries.map((e) => (e.role === "account" ? e : { ...e, categoryId }));
}
