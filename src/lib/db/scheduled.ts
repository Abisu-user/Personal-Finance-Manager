/**
 * 重複交易與分期付款：規則／計畫的增修，以及到期交易的自動產生。
 *
 * 自動產生的交易使用固定 ID（stableUuid）與 externalId：
 *   - 同一台裝置重複執行不會重複記帳（已存在就略過）
 *   - 兩台裝置離線各自產生同一期，同步時會合併成同一筆
 * 規則／計畫上的游標（lastHandledDate、generatedPeriods）記錄處理到哪裡，
 * 使用者刪除某一筆自動產生的交易後不會再被補回來。
 */
import type { Account, InstallmentPlan, RecurringRule, Transaction, TransactionEntry } from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { enqueue, newRecordBase } from "@/lib/db/repository";
import { recurringTradeLink, saveTrade, type TradeInput } from "@/lib/db/investments";
import { buildExpenseEntries, buildIncomeEntries, buildTransferEntries, validateEntries } from "@/lib/finance/ledger";
import { dueOccurrences, installmentSchedule, type InstallmentPeriod } from "@/lib/finance/recurring";
import { dec, toStr } from "@/lib/money/decimal";
import { stableUuid, uuid } from "@/lib/utils/id";
import { localDate, nowISO, toOccurredAt } from "@/lib/utils/time";

export type RecurringRuleInput = Omit<RecurringRule, keyof ReturnType<typeof newRecordBase> | "id" | "lastHandledDate">;
export type InstallmentPlanInput = Omit<
  InstallmentPlan,
  keyof ReturnType<typeof newRecordBase> | "id" | "generatedPeriods" | "status"
>;

function checkRule(r: RecurringRuleInput) {
  if (!(dec(r.amount).gt(0))) throw new Error("金額必須大於 0");
  if (!r.accountId) throw new Error("請選擇帳戶");
  if (r.kind === "transfer" && (!r.toAccountId || r.toAccountId === r.accountId)) throw new Error("請選擇不同的轉入帳戶");
  if (r.kind === "investment_buy") {
    if (!r.assetId) throw new Error("請選擇要買的股票");
    if (r.autoCreate) throw new Error("定期定額每次都需要確認實際成交股數與價格");
  } else if (r.kind !== "transfer" && !r.categoryId) throw new Error("請選擇分類");
  if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 999) throw new Error("重複間隔請輸入 1–999");
  if (r.endDate && r.endDate < r.startDate) throw new Error("結束日期不能早於開始日期");
}

export async function createRecurringRule(db: FinanceDB, input: RecurringRuleInput): Promise<RecurringRule> {
  checkRule(input);
  const rule: RecurringRule = { ...newRecordBase(), id: uuid(), ...input, lastHandledDate: null };
  await db.transaction("rw", db.recurringRules, db.syncQueue, async () => {
    await db.recurringRules.add(rule);
    await enqueue(db, "recurringRules", rule, "upsert");
  });
  return rule;
}

export async function updateRecurringRule(db: FinanceDB, id: string, patch: Partial<RecurringRule>) {
  await db.transaction("rw", db.recurringRules, db.syncQueue, async () => {
    const cur = await db.recurringRules.get(id);
    if (!cur || cur.deletedAt) throw new Error("找不到重複交易");
    const next: RecurringRule = { ...cur, ...patch, id, revision: cur.revision + 1, updatedAt: nowISO() };
    checkRule(next);
    await db.recurringRules.put(next);
    await enqueue(db, "recurringRules", next, "upsert");
  });
}

/** 刪除規則（軟刪除）。已記帳的交易保留。 */
export async function deleteRecurringRule(db: FinanceDB, id: string) {
  await db.transaction("rw", db.recurringRules, db.syncQueue, async () => {
    const cur = await db.recurringRules.get(id);
    if (!cur || cur.deletedAt) return;
    const now = nowISO();
    const next = { ...cur, deletedAt: now, updatedAt: now, revision: cur.revision + 1 };
    await db.recurringRules.put(next);
    await enqueue(db, "recurringRules", next, "delete");
  });
}

function ruleEntries(rule: RecurringRule, amount: string, accounts: Map<string, Account>): { kind: Transaction["kind"]; entries: TransactionEntry[] } {
  const acc = accounts.get(rule.accountId);
  if (!acc || acc.deletedAt) throw new Error(`「${rule.title}」的帳戶已不存在`);
  if (rule.kind === "transfer") {
    const to = rule.toAccountId ? accounts.get(rule.toAccountId) : undefined;
    if (!to || to.deletedAt) throw new Error(`「${rule.title}」的轉入帳戶已不存在`);
    if (to.currency !== acc.currency) throw new Error(`「${rule.title}」為跨幣別轉帳，請手動記帳`);
    return {
      kind: to.type === "credit_card" ? "card_payment" : "transfer",
      entries: buildTransferEntries({ fromAccountId: acc.id, toAccountId: to.id, amountOut: amount, currencyOut: acc.currency }),
    };
  }
  const build = rule.kind === "income" ? buildIncomeEntries : buildExpenseEntries;
  return { kind: rule.kind, entries: build({ accountId: acc.id, categoryId: rule.categoryId!, amount, currency: acc.currency }) };
}

function recurringTx(rule: RecurringRule, date: string, amount: string, accounts: Map<string, Account>): Transaction {
  const key = `recurring:${rule.id}:${date}`;
  const { kind, entries } = ruleEntries(rule, amount, accounts);
  validateEntries(kind, entries);
  return {
    ...newRecordBase(),
    id: stableUuid(key),
    kind,
    title: rule.title,
    occurredAt: toOccurredAt(date, "09:00"),
    occurredDate: date,
    entries,
    fxRate: null,
    note: rule.note,
    tagIds: [...rule.tagIds],
    investmentTradeId: null,
    recurringRuleId: rule.id,
    installmentPlanId: null,
    refundOfId: null,
    externalId: key,
    source: "recurring",
  };
}

async function putGenerated(db: FinanceDB, tx: Transaction): Promise<boolean> {
  const existing = (await db.transactions.get(tx.id)) ?? (await db.transactions.where("externalId").equals(tx.externalId!).first());
  if (existing) return false; // 已產生過（或已從其他裝置同步下來）
  await db.transactions.add(tx);
  await enqueue(db, "transactions", tx, "upsert");
  return true;
}

async function advanceRule(db: FinanceDB, rule: RecurringRule, date: string) {
  const cur = (await db.recurringRules.get(rule.id)) ?? rule;
  if (cur.lastHandledDate && cur.lastHandledDate >= date) return;
  const next = { ...cur, lastHandledDate: date, revision: cur.revision + 1, updatedAt: nowISO() };
  await db.recurringRules.put(next);
  await enqueue(db, "recurringRules", next, "upsert");
}

/** 待確認的重複交易：只能依序處理，回傳每條規則最早的一筆與總筆數 */
export interface PendingOccurrence {
  rule: RecurringRule;
  date: string;
  count: number;
}

export function pendingOccurrences(rules: RecurringRule[], today = localDate()): PendingOccurrence[] {
  return rules
    .filter((r) => !r.deletedAt && !r.isPaused && !r.autoCreate)
    .map((r) => {
      const due = dueOccurrences(r, today);
      return due.length ? { rule: r, date: due[0], count: due.length } : null;
    })
    .filter((x): x is PendingOccurrence => !!x)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** 確認一筆待確認的重複交易（可修改這一次的金額） */
export async function confirmOccurrence(db: FinanceDB, ruleId: string, date: string, amount?: string, today = localDate()) {
  const accounts = new Map((await db.accounts.toArray()).map((a) => [a.id, a]));
  await db.transaction("rw", db.recurringRules, db.transactions, db.syncQueue, async () => {
    const rule = await db.recurringRules.get(ruleId);
    if (!rule || rule.deletedAt) throw new Error("找不到重複交易");
    if (rule.kind === "investment_buy") throw new Error("定期定額請填寫實際成交股數與價格");
    const due = dueOccurrences(rule, today);
    if (due[0] !== date) throw new Error("請依日期順序處理");
    const amt = amount && dec(amount).gt(0) ? toStr(dec(amount)) : rule.amount;
    await putGenerated(db, recurringTx(rule, date, amt, accounts));
    await advanceRule(db, rule, date);
  });
}

/** 確認定期定額的一期：以實際成交資料建立買入（固定 ID，兩台裝置不會重複） */
export async function confirmInvestmentOccurrence(
  db: FinanceDB,
  ruleId: string,
  date: string,
  trade: Omit<TradeInput, "type" | "assetId">,
  today = localDate(),
) {
  await db.transaction(
    "rw",
    [db.recurringRules, db.investmentAssets, db.investmentTrades, db.transactions, db.accounts, db.categories, db.syncQueue],
    async () => {
      const rule = await db.recurringRules.get(ruleId);
      if (!rule || rule.deletedAt) throw new Error("找不到重複交易");
      if (rule.kind !== "investment_buy" || !rule.assetId) throw new Error("這不是定期定額");
      const due = dueOccurrences(rule, today);
      if (due[0] !== date) throw new Error("請依日期順序處理");
      await saveTrade(db, { ...trade, type: "buy", assetId: rule.assetId, tradeTime: trade.tradeTime ?? "09:00:00" }, undefined, recurringTradeLink(rule.id, date));
      await advanceRule(db, rule, date);
    },
  );
}

/** 略過這一次（不記帳） */
export async function skipOccurrence(db: FinanceDB, ruleId: string, date: string, today = localDate()) {
  await db.transaction("rw", db.recurringRules, db.syncQueue, async () => {
    const rule = await db.recurringRules.get(ruleId);
    if (!rule || rule.deletedAt) throw new Error("找不到重複交易");
    const due = dueOccurrences(rule, today);
    if (due[0] !== date) throw new Error("請依日期順序處理");
    await advanceRule(db, rule, date);
  });
}

// ------------------------------------------------------------------ 分期

function checkPlan(p: InstallmentPlanInput) {
  if (!p.title.trim()) throw new Error("請輸入名稱");
  if (!dec(p.totalAmount).gt(0)) throw new Error("分期金額必須大於 0");
  if (dec(p.fee || "0").isNegative()) throw new Error("手續費不能是負數");
  if (!Number.isInteger(p.periods) || p.periods < 2 || p.periods > 120) throw new Error("期數請輸入 2–120");
  if (!p.accountId) throw new Error("請選擇扣款帳戶");
  if (!p.categoryId) throw new Error("請選擇分類");
}

export async function createInstallmentPlan(db: FinanceDB, input: InstallmentPlanInput): Promise<InstallmentPlan> {
  checkPlan(input);
  const plan: InstallmentPlan = { ...newRecordBase(), id: uuid(), ...input, fee: input.fee || "0", generatedPeriods: 0, status: "active" };
  await db.transaction("rw", db.installmentPlans, db.syncQueue, async () => {
    await db.installmentPlans.add(plan);
    await enqueue(db, "installmentPlans", plan, "upsert");
  });
  return plan;
}

async function savePlan(db: FinanceDB, cur: InstallmentPlan, patch: Partial<InstallmentPlan>) {
  const next: InstallmentPlan = { ...cur, ...patch, revision: cur.revision + 1, updatedAt: nowISO() };
  await db.installmentPlans.put(next);
  await enqueue(db, "installmentPlans", next, "upsert");
  return next;
}

/** 修改名稱、備註（金額、期數等已產生交易後不能改，避免與付款紀錄不一致） */
export async function updateInstallmentPlan(db: FinanceDB, id: string, patch: Partial<InstallmentPlanInput>) {
  await db.transaction("rw", db.installmentPlans, db.syncQueue, async () => {
    const cur = await db.installmentPlans.get(id);
    if (!cur || cur.deletedAt) throw new Error("找不到分期");
    const structural = ["totalAmount", "periods", "fee", "firstDate", "accountId"] as const;
    if (cur.generatedPeriods > 0 && structural.some((k) => k in patch && patch[k] !== cur[k]))
      throw new Error("已有付款紀錄，不能修改金額、期數、日期或帳戶；可取消後重新建立");
    const next = { ...cur, ...patch };
    checkPlan(next);
    await savePlan(db, cur, patch);
  });
}

function installmentTx(plan: InstallmentPlan, period: InstallmentPeriod | null, acc: Account, feeCategoryId: string | null, payoff?: { principal: string; fee: string; date: string }): Transaction {
  const key = payoff ? `installment:${plan.id}:payoff` : `installment:${plan.id}:${period!.n}`;
  const principal = payoff ? dec(payoff.principal) : period!.principal;
  const fee = payoff ? dec(payoff.fee || "0") : period!.fee;
  const date = payoff ? payoff.date : period!.date;
  const entries = buildExpenseEntries({ accountId: acc.id, categoryId: plan.categoryId, amount: toStr(principal), currency: acc.currency });
  if (fee.gt(0)) {
    if (!feeCategoryId) throw new Error("找不到「手續費」分類");
    entries.push(...buildExpenseEntries({ accountId: acc.id, categoryId: feeCategoryId, amount: toStr(fee), currency: acc.currency }));
  }
  validateEntries("expense", entries);
  return {
    ...newRecordBase(),
    id: stableUuid(key),
    kind: "expense",
    title: payoff ? `${plan.title}（提前清償）` : `${plan.title}（${period!.n}/${plan.periods}）`,
    occurredAt: toOccurredAt(date, "09:00"),
    occurredDate: date,
    entries,
    fxRate: null,
    note: plan.note,
    tagIds: [],
    investmentTradeId: null,
    recurringRuleId: null,
    installmentPlanId: plan.id,
    refundOfId: null,
    externalId: key,
    source: "recurring",
  };
}

/** 提前清償：剩餘本金（加上使用者輸入的手續費）一次記一筆，計畫標記完成 */
export async function payOffInstallment(db: FinanceDB, id: string, p: { fee: string; date: string }) {
  const accounts = new Map((await db.accounts.toArray()).map((a) => [a.id, a]));
  const feeCat = (await db.categories.toArray()).find((c) => c.systemKey === "fee" && !c.deletedAt)?.id ?? null;
  await db.transaction("rw", db.installmentPlans, db.transactions, db.syncQueue, async () => {
    const plan = await db.installmentPlans.get(id);
    if (!plan || plan.deletedAt || plan.status !== "active") throw new Error("這個分期已結束");
    const acc = accounts.get(plan.accountId);
    if (!acc) throw new Error("扣款帳戶已不存在");
    const rest = installmentSchedule(plan, acc.currency).slice(plan.generatedPeriods);
    const principal = rest.reduce((s, r) => s.plus(r.principal), dec(0));
    if (principal.gt(0)) await putGenerated(db, installmentTx(plan, null, acc, feeCat, { principal: toStr(principal), fee: p.fee, date: p.date }));
    await savePlan(db, plan, { status: "completed", generatedPeriods: plan.periods });
  });
}

/** 取消分期：停止產生後續期數，已產生的保留 */
export async function cancelInstallment(db: FinanceDB, id: string) {
  await db.transaction("rw", db.installmentPlans, db.syncQueue, async () => {
    const plan = await db.installmentPlans.get(id);
    if (!plan || plan.deletedAt || plan.status !== "active") return;
    await savePlan(db, plan, { status: "cancelled" });
  });
}

/** 刪除分期計畫（只能刪除尚未產生任何一期的計畫） */
export async function deleteInstallmentPlan(db: FinanceDB, id: string) {
  await db.transaction("rw", db.installmentPlans, db.syncQueue, async () => {
    const plan = await db.installmentPlans.get(id);
    if (!plan || plan.deletedAt) return;
    if (plan.generatedPeriods > 0) throw new Error("已有付款紀錄，請改用「取消分期」");
    const now = nowISO();
    const next = { ...plan, deletedAt: now, updatedAt: now, revision: plan.revision + 1 };
    await db.installmentPlans.put(next);
    await enqueue(db, "installmentPlans", next, "delete");
  });
}

// ------------------------------------------------------------------ 自動產生

export interface GenerateReport {
  created: number;
  errors: string[];
}

/**
 * 產生所有到期的自動交易：自動記帳的重複交易、進行中的分期。
 * 開啟 App、回到前景時呼叫；重複呼叫不會重複記帳。
 */
export async function generateDueTransactions(db: FinanceDB, today = localDate()): Promise<GenerateReport> {
  const report: GenerateReport = { created: 0, errors: [] };
  const accounts = new Map((await db.accounts.toArray()).map((a) => [a.id, a]));
  const feeCat = (await db.categories.toArray()).find((c) => c.systemKey === "fee" && !c.deletedAt)?.id ?? null;

  const rules = (await db.recurringRules.toArray()).filter((r) => !r.deletedAt && !r.isPaused && r.autoCreate);
  for (const rule of rules) {
    const dates = dueOccurrences(rule, today);
    if (!dates.length) continue;
    try {
      const txs = dates.map((d) => recurringTx(rule, d, rule.amount, accounts));
      await db.transaction("rw", db.recurringRules, db.transactions, db.syncQueue, async () => {
        const cur = await db.recurringRules.get(rule.id);
        if (!cur || cur.deletedAt || cur.lastHandledDate !== rule.lastHandledDate) return; // 已被其他流程處理
        for (const tx of txs) if (await putGenerated(db, tx)) report.created++;
        await advanceRule(db, cur, dates[dates.length - 1]);
      });
    } catch (e) {
      report.errors.push(e instanceof Error ? e.message : String(e));
    }
  }

  const plans = (await db.installmentPlans.toArray()).filter((p) => !p.deletedAt && p.status === "active");
  for (const plan of plans) {
    const acc = accounts.get(plan.accountId);
    if (!acc) {
      report.errors.push(`分期「${plan.title}」的扣款帳戶已不存在`);
      continue;
    }
    const due = installmentSchedule(plan, acc.currency).filter((p) => p.n > plan.generatedPeriods && p.date <= today);
    if (!due.length) continue;
    try {
      const txs = due.map((p) => installmentTx(plan, p, acc, feeCat));
      await db.transaction("rw", db.installmentPlans, db.transactions, db.syncQueue, async () => {
        const cur = await db.installmentPlans.get(plan.id);
        if (!cur || cur.deletedAt || cur.generatedPeriods !== plan.generatedPeriods || cur.status !== "active") return;
        for (const tx of txs) if (await putGenerated(db, tx)) report.created++;
        const n = due[due.length - 1].n;
        await savePlan(db, cur, { generatedPeriods: n, status: n >= cur.periods ? "completed" : "active" });
      });
    } catch (e) {
      report.errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return report;
}
