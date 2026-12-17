import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import {
  getTodayInTimeZone,
  isBoundedIsoDate,
  toLocalIsoDateInTimeZone,
} from "@/domain/dates";
import {
  convertMinorUnits,
  convertMinorUnitsRational,
  resolveCurrencyPairRate,
  type RateQuote,
} from "@/domain/exchange";
import {
  advanceDueDate,
  allocateWalletBalanceAcrossBills,
  buildUpcomingItems,
  canSkipRecurringItem,
  computeSubscriptionBurnTotals,
  computeSubscriptionMetrics,
  estimateVariableBillMinor,
  type RecurringIntervalUnit,
  type RecurringKind,
  type SubscriptionBurnTotals,
  type SubscriptionMetrics,
  type UpcomingItem,
} from "@/domain/recurring";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountsWithBalances,
  type AccountWithComputed,
} from "./accounts";
import { db } from "./db";
import { getPgErrorCode } from "./db/errors";
import {
  category,
  financialAccount,
  recurringItem,
  transaction,
  type PeriodRow,
  type RecurringItemRow,
} from "./db/schema";
import { getDailyRate, getRatesToHome, type StoredRateInfo } from "./rates";
import {
  getTransactionById,
  verifyAccountsBalanceSafeTx,
  type TransactionWithDetails,
} from "./transactions";
import {
  getOrCreateUserSettings,
  lockUserSettingsTx,
  type DbOrTx,
} from "./users";

export interface RecurringItemWithDetails extends RecurringItemRow {
  expectedAmountMinor: number;
  homeAmountMinor: number | null;
  accountCurrency: string | null;
  accountName: string | null;
  accountType: "cash" | "debit" | "credit" | "wallet" | null;
  expectedAccountAmountMinor: number | null;
  categoryName: string | null;
  walletBalanceMinor: number | null;
  walletTopUpNeededMinor: number | null;
  walletTopUpHomeMinor: number | null;
  subscriptionMetrics: SubscriptionMetrics | null;
}

export interface CreateRecurringInput {
  kind: RecurringKind;
  name: string;
  amountMinor: number;
  currency: string;
  isVariable?: boolean;
  startsPeriod?: boolean;
  intervalUnit?: RecurringIntervalUnit;
  intervalCount?: number;
  anchorDay?: number;
  nextDueDate: string;
  defaultAccountId?: string | null;
  categoryId?: string | null;
  active?: boolean;
}

export interface UpdateRecurringInput {
  name?: string;
  amountMinor?: number;
  currency?: string;
  isVariable?: boolean;
  startsPeriod?: boolean;
  intervalUnit?: RecurringIntervalUnit;
  intervalCount?: number;
  anchorDay?: number;
  nextDueDate?: string;
  defaultAccountId?: string | null;
  categoryId?: string | null;
  active?: boolean;
}

export interface ConfirmRecurringInput {
  occurrenceDate: string;
  accountId: string;
  amountMinor: number;
  originalAmountMinor?: number | null;
  occurredOn?: string;
  note?: string | null;
  updateFutureAmount?: boolean;
}

export interface PaydayPlanSnapshot {
  period: PeriodRow;
  spendableBeforeMinor: number | null;
  salaryAmountHomeMinor: number;
  salaryOriginalAmountMinor?: number | null;
  salaryOriginalCurrency?: string | null;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  savingMinor: number;
  sweptMinor: number;
  safeToSpendAfterMinor: number;
  safeToSpendAfterIncomplete: boolean;
  sweepSkippedIncomplete: boolean;
  missingRatePairs: string[];
}

interface RecentVariablePaymentSqlRow {
  recurring_item_id: string;
  amount_minor: string;
  currency: string;
  original_amount_minor: string | null;
  original_currency: string | null;
}

export async function listRecurringItems(
  userId: string,
  homeCurrency: string,
  options?: {
    timeZone?: string | null;
    activeCurrencies?: readonly string[];
    preloadedAccounts?: readonly AccountWithComputed[];
    conn?: DbOrTx;
    cacheOnlyRates?: boolean;
    now?: Date;
  },
): Promise<{
  items: RecurringItemWithDetails[];
  subscriptionBurn: SubscriptionBurnTotals;
}> {
  const conn = options?.conn ?? db;
  const cacheOnlyRates = options?.cacheOnlyRates ?? false;

  const [rows, accountsResult, categories] = await Promise.all([
    conn
      .select()
      .from(recurringItem)
      .where(eq(recurringItem.userId, userId))
      .orderBy(
        asc(recurringItem.kind),
        asc(recurringItem.nextDueDate),
        asc(recurringItem.createdAt),
      ),
    options?.preloadedAccounts
      ? Promise.resolve({ accounts: [...options.preloadedAccounts] })
      : listAccountsWithBalances(userId, homeCurrency, {
          includeArchived: true,
          timeZone: options?.timeZone,
          activeCurrencies: options?.activeCurrencies,
          conn,
          cacheOnlyRates,
          now: options?.now,
        }),
    conn
      .select({ id: category.id, name: category.name })
      .from(category)
      .where(eq(category.userId, userId)),
  ]);

  if (rows.length === 0) {
    return {
      items: [],
      subscriptionBurn: {
        monthlyBurnHomeMinor: 0,
        yearlyBurnHomeMinor: 0,
        missingRateCurrencies: [],
      },
    };
  }

  const accountMap = new Map(accountsResult.accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  // F7 & F17: Select the last 3 qualifying payments per variable bill in SQL
  // (filtered to the bill's current currency via window function).
  const hasVariableBills = rows.some((r) => r.kind === "bill" && r.isVariable);
  const recentPaymentsByItem = new Map<
    string,
    {
      amountMinor: number;
      currency: string;
      originalAmountMinor: number | null;
      originalCurrency: string | null;
    }[]
  >();

  if (hasVariableBills) {
    const sqlRes = await conn.execute(sql`
      SELECT
        recurring_item_id,
        amount_minor::text AS amount_minor,
        currency,
        original_amount_minor::text AS original_amount_minor,
        original_currency
      FROM (
        SELECT
          t.recurring_item_id,
          t.amount_minor,
          t.currency,
          t.original_amount_minor,
          t.original_currency,
          ROW_NUMBER() OVER (
            PARTITION BY t.recurring_item_id
            ORDER BY t.occurred_on DESC, t.created_at DESC, t.id DESC
          ) AS rn
        FROM transactions t
        INNER JOIN recurring_items ri
          ON ri.id = t.recurring_item_id
          AND ri.user_id = t.user_id
        WHERE t.user_id = ${userId}
          AND t.deleted_at IS NULL
          AND t.type = 'expense'
          AND ri.kind = 'bill'
          AND ri.is_variable = true
          AND (
            (t.original_currency = ri.currency AND t.original_amount_minor IS NOT NULL)
            OR (t.original_currency IS NULL AND t.currency = ri.currency)
          )
      ) ranked
      WHERE rn <= 3
      ORDER BY recurring_item_id, rn
    `);

    const sqlRows = sqlRes.rows as unknown as RecentVariablePaymentSqlRow[];
    for (const p of sqlRows) {
      const list = recentPaymentsByItem.get(p.recurring_item_id) ?? [];
      list.push({
        amountMinor: Number(p.amount_minor),
        currency: p.currency,
        originalAmountMinor:
          p.original_amount_minor !== null
            ? Number(p.original_amount_minor)
            : null,
        originalCurrency: p.original_currency,
      });
      recentPaymentsByItem.set(p.recurring_item_id, list);
    }
  }

  // Collect needed exchange rates (item -> homeCurrency, account -> homeCurrency, and direct pairs).
  const activeSet = options?.activeCurrencies
    ? new Set(options.activeCurrencies)
    : null;
  const homeNeededCurrencies = new Set<string>();
  const directPairsNeeded = new Map<string, { base: string; quote: string }>();

  for (const r of rows) {
    if (
      r.currency !== homeCurrency &&
      (!activeSet || activeSet.has(r.currency))
    ) {
      homeNeededCurrencies.add(r.currency);
    }
    const acc = r.defaultAccountId
      ? (accountMap.get(r.defaultAccountId) ?? null)
      : null;
    if (acc && acc.currency !== homeCurrency && (!activeSet || activeSet.has(acc.currency))) {
      homeNeededCurrencies.add(acc.currency);
    }
    if (
      acc &&
      acc.currency !== r.currency &&
      acc.currency !== homeCurrency &&
      r.currency !== homeCurrency &&
      (!activeSet ||
        (activeSet.has(r.currency) && activeSet.has(acc.currency)))
    ) {
      directPairsNeeded.set(`${r.currency}->${acc.currency}`, {
        base: r.currency,
        quote: acc.currency,
      });
    }
  }

  const [ratesToHome, directPairResults] = await Promise.all([
    getRatesToHome(homeCurrency, Array.from(homeNeededCurrencies), {
      conn,
      cacheOnly: cacheOnlyRates,
    }),
    Promise.all(
      Array.from(directPairsNeeded.values()).map(async (pair) => ({
        key: `${pair.base}->${pair.quote}`,
        info: await getDailyRate(pair.base, pair.quote, {
          conn,
          cacheOnly: cacheOnlyRates,
        }),
      })),
    ),
  ]);

  const dailyRateQuotes: RateQuote[] = [];
  for (const info of ratesToHome.values()) {
    dailyRateQuotes.push({
      base: info.base,
      quote: info.quote,
      rate: info.rate,
    });
  }
  for (const entry of directPairResults) {
    if (entry.info) {
      const info: StoredRateInfo = entry.info;
      dailyRateQuotes.push({
        base: info.base,
        quote: info.quote,
        rate: info.rate,
      });
    }
  }

  const todayIso = getTodayInTimeZone(options?.timeZone, options?.now);

  // First pass: compute expectedAmountMinor, homeAmountMinor, expectedAccountAmountMinor, subscriptionMetrics.
  const preliminary = rows.map((row) => {
    const linkedAccount = row.defaultAccountId
      ? (accountMap.get(row.defaultAccountId) ?? null)
      : null;
    const cat = row.categoryId ? categoryMap.get(row.categoryId) : undefined;

    const expectedAmountMinor =
      row.kind === "bill" && row.isVariable
        ? estimateVariableBillMinor(
            recentPaymentsByItem.get(row.id) ?? [],
            row.currency,
            row.amountMinor,
          )
        : row.amountMinor;

    const resolvedHomeRate = resolveCurrencyPairRate({
      fromCurrency: row.currency,
      toCurrency: homeCurrency,
      homeCurrency,
      fromAccount: linkedAccount,
      dailyRates: dailyRateQuotes,
    });

    const homeAmountMinor = resolvedHomeRate
      ? convertMinorUnitsRational(
          expectedAmountMinor,
          row.currency,
          homeCurrency,
          resolvedHomeRate.rate,
        )
      : null;

    let expectedAccountAmountMinor: number | null = null;
    if (linkedAccount) {
      if (linkedAccount.currency === row.currency) {
        expectedAccountAmountMinor = expectedAmountMinor;
      } else {
        const resolvedToAccount = resolveCurrencyPairRate({
          fromCurrency: row.currency,
          toCurrency: linkedAccount.currency,
          homeCurrency,
          toAccount: linkedAccount,
          dailyRates: dailyRateQuotes,
        });
        if (resolvedToAccount) {
          expectedAccountAmountMinor = convertMinorUnitsRational(
            expectedAmountMinor,
            row.currency,
            linkedAccount.currency,
            resolvedToAccount.rate,
          );
        }
      }
    }

    const subscriptionMetrics =
      row.kind === "subscription"
        ? computeSubscriptionMetrics({
            amountMinor: row.amountMinor,
            currency: row.currency,
            homeCurrency,
            intervalUnit: row.intervalUnit,
            intervalCount: row.intervalCount,
            nextDueDate: row.nextDueDate,
            lastPaidDate: row.lastPaidDate,
            createdOn: toLocalIsoDateInTimeZone(
              row.createdAt,
              options?.timeZone,
            ),
            todayIso,
            rateToHome: resolvedHomeRate?.rate ?? null,
          })
        : null;

    return {
      row,
      linkedAccount,
      cat,
      expectedAmountMinor,
      homeAmountMinor,
      expectedAccountAmountMinor,
      subscriptionMetrics,
    };
  });

  // F9: Allocate each wallet's balance ONCE across its active bills in due-date order.
  const walletBillsByAccountId = new Map<
    string,
    { id: string; nextDueDate: string; expectedInWalletMinor: number | null }[]
  >();
  for (const entry of preliminary) {
    if (
      entry.row.kind === "bill" &&
      entry.row.active &&
      entry.linkedAccount?.type === "wallet"
    ) {
      const list = walletBillsByAccountId.get(entry.linkedAccount.id) ?? [];
      list.push({
        id: entry.row.id,
        nextDueDate: entry.row.nextDueDate,
        expectedInWalletMinor: entry.expectedAccountAmountMinor,
      });
      walletBillsByAccountId.set(entry.linkedAccount.id, list);
    }
  }

  const walletAllocations = new Map<string, number | null>();
  for (const [walletId, bills] of walletBillsByAccountId.entries()) {
    const walletAcc = accountMap.get(walletId);
    if (!walletAcc) continue;
    const allocMap = allocateWalletBalanceAcrossBills(
      walletAcc.balanceMinor,
      bills,
    );
    for (const [billId, alloc] of allocMap.entries()) {
      walletAllocations.set(billId, alloc.topUpNeededMinor);
    }
  }

  const items: RecurringItemWithDetails[] = preliminary.map((entry) => {
    const {
      row,
      linkedAccount,
      cat,
      expectedAmountMinor,
      homeAmountMinor,
      expectedAccountAmountMinor,
      subscriptionMetrics,
    } = entry;

    const isWalletBill =
      row.kind === "bill" && linkedAccount?.type === "wallet";
    const walletBalanceMinor = isWalletBill
      ? (linkedAccount?.balanceMinor ?? null)
      : null;

    let walletTopUpNeededMinor: number | null = null;
    let walletTopUpHomeMinor: number | null = null;

    if (isWalletBill && linkedAccount) {
      walletTopUpNeededMinor = row.active
        ? (walletAllocations.get(row.id) ?? null)
        : expectedAccountAmountMinor !== null
          ? Math.max(
              0,
              expectedAccountAmountMinor - Math.max(0, linkedAccount.balanceMinor),
            )
          : null;

      if (walletTopUpNeededMinor !== null) {
        if (linkedAccount.currency === homeCurrency) {
          walletTopUpHomeMinor = walletTopUpNeededMinor;
        } else {
          const walletToHome = resolveCurrencyPairRate({
            fromCurrency: linkedAccount.currency,
            toCurrency: homeCurrency,
            homeCurrency,
            fromAccount: linkedAccount,
            dailyRates: dailyRateQuotes,
          });
          walletTopUpHomeMinor = walletToHome
            ? convertMinorUnitsRational(
                walletTopUpNeededMinor,
                linkedAccount.currency,
                homeCurrency,
                walletToHome.rate,
              )
            : null;
        }
      }
    }

    return {
      ...row,
      expectedAmountMinor,
      homeAmountMinor,
      accountCurrency: linkedAccount?.currency ?? null,
      accountName: linkedAccount?.name ?? null,
      accountType: linkedAccount?.type ?? null,
      expectedAccountAmountMinor,
      categoryName: cat?.name ?? null,
      walletBalanceMinor,
      walletTopUpNeededMinor,
      walletTopUpHomeMinor,
      subscriptionMetrics,
    };
  });

  const subscriptionBurn = computeSubscriptionBurnTotals(
    items
      .filter((i) => i.kind === "subscription" && i.subscriptionMetrics !== null)
      .map((i) => ({
        active: i.active,
        currency: i.currency,
        metrics: i.subscriptionMetrics!,
      })),
  );

  return { items, subscriptionBurn };
}

export async function getRecurringItemById(
  userId: string,
  id: string,
): Promise<RecurringItemRow | null> {
  const [row] = await db
    .select()
    .from(recurringItem)
    .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
    .limit(1);
  return row ?? null;
}

async function validateRecurringReferencesTx(
  tx: DbOrTx,
  userId: string,
  kind: RecurringKind,
  defaultAccountId: string | null,
  categoryId: string | null,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (kind === "income" && !defaultAccountId) {
    return {
      ok: false,
      status: 400,
      error: "Expected income requires a linked receiving account",
    };
  }

  if (defaultAccountId) {
    const [acc] = await tx
      .select({ id: financialAccount.id })
      .from(financialAccount)
      .where(
        and(
          eq(financialAccount.userId, userId),
          eq(financialAccount.id, defaultAccountId),
        ),
      )
      .limit(1);
    if (!acc) {
      return { ok: false, status: 404, error: "Default account not found" };
    }
  }

  if (categoryId) {
    const [cat] = await tx
      .select({ id: category.id, kind: category.kind })
      .from(category)
      .where(and(eq(category.userId, userId), eq(category.id, categoryId)))
      .limit(1);
    if (!cat) {
      return { ok: false, status: 404, error: "Category not found" };
    }
    const expectedKind = kind === "income" ? "income" : "expense";
    if (cat.kind !== expectedKind) {
      return {
        ok: false,
        status: 400,
        error: "Category kind does not match recurring item kind",
      };
    }
  }

  return { ok: true };
}

export async function createRecurringItem(
  userId: string,
  input: CreateRecurringInput,
): Promise<
  | { ok: true; item: RecurringItemRow }
  | { ok: false; status: number; code?: string; error: string }
> {
  if (input.isVariable !== undefined && input.kind !== "bill") {
    return {
      ok: false,
      status: 400,
      code: "INVALID_FIELD_FOR_KIND",
      error: "isVariable only applies to bills",
    };
  }
  if (input.startsPeriod !== undefined && input.kind !== "income") {
    return {
      ok: false,
      status: 400,
      code: "INVALID_FIELD_FOR_KIND",
      error: "startsPeriod only applies to expected income",
    };
  }

  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);
    if (!settings.activeCurrencies.includes(input.currency)) {
      return {
        ok: false as const,
        status: 400,
        code: "INACTIVE_CURRENCY",
        error: `Currency ${input.currency} is not enabled`,
      };
    }

    const refCheck = await validateRecurringReferencesTx(
      tx,
      userId,
      input.kind,
      input.defaultAccountId ?? null,
      input.categoryId ?? null,
    );
    if (!refCheck.ok) {
      return refCheck;
    }

    const isActive = input.active ?? true;
    const startsPeriod =
      input.kind === "income" ? (input.startsPeriod ?? false) : false;

    // Enforce at most one active salary item per user.
    if (startsPeriod && isActive) {
      await tx
        .update(recurringItem)
        .set({ startsPeriod: false })
        .where(
          and(
            eq(recurringItem.userId, userId),
            eq(recurringItem.startsPeriod, true),
          ),
        );
    }

    const anchorDay =
      input.anchorDay ?? Number(input.nextDueDate.slice(8, 10));

    const [created] = await tx
      .insert(recurringItem)
      .values({
        userId,
        kind: input.kind,
        name: input.name.trim(),
        amountMinor: input.amountMinor,
        currency: input.currency,
        isVariable: input.kind === "bill" ? (input.isVariable ?? false) : false,
        startsPeriod,
        intervalUnit: input.intervalUnit ?? "month",
        intervalCount: input.intervalCount ?? 1,
        anchorDay,
        nextDueDate: input.nextDueDate,
        defaultAccountId: input.defaultAccountId ?? null,
        categoryId: input.categoryId ?? null,
        active: isActive,
      })
      .returning();

    return { ok: true as const, item: created };
  });
}

export async function updateRecurringItem(
  userId: string,
  id: string,
  input: UpdateRecurringInput,
): Promise<
  | { ok: true; item: RecurringItemRow }
  | { ok: false; status: number; code?: string; error: string }
> {
  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);

    const [existing] = await tx
      .select()
      .from(recurringItem)
      .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
      .for("update");

    if (!existing) {
      return {
        ok: false as const,
        status: 404,
        error: "Recurring item not found",
      };
    }

    // F13: Reject fields that do not apply to the item kind with 400.
    if (input.isVariable !== undefined && existing.kind !== "bill") {
      return {
        ok: false as const,
        status: 400,
        code: "INVALID_FIELD_FOR_KIND",
        error: "isVariable only applies to bills",
      };
    }
    if (input.startsPeriod !== undefined && existing.kind !== "income") {
      return {
        ok: false as const,
        status: 400,
        code: "INVALID_FIELD_FOR_KIND",
        error: "startsPeriod only applies to expected income",
      };
    }

    if (
      input.currency !== undefined &&
      input.currency !== existing.currency &&
      !settings.activeCurrencies.includes(input.currency)
    ) {
      return {
        ok: false as const,
        status: 400,
        code: "INACTIVE_CURRENCY",
        error: `Currency ${input.currency} is not enabled`,
      };
    }

    const nextDefaultAccountId =
      input.defaultAccountId !== undefined
        ? input.defaultAccountId
        : existing.defaultAccountId;
    const nextCategoryId =
      input.categoryId !== undefined ? input.categoryId : existing.categoryId;

    const refCheck = await validateRecurringReferencesTx(
      tx,
      userId,
      existing.kind,
      nextDefaultAccountId,
      nextCategoryId,
    );
    if (!refCheck.ok) {
      return refCheck;
    }

    const nextStartsPeriod =
      input.startsPeriod !== undefined
        ? input.startsPeriod
        : existing.startsPeriod;
    const nextActive =
      input.active !== undefined ? input.active : existing.active;

    if (nextStartsPeriod && nextActive) {
      await tx
        .update(recurringItem)
        .set({ startsPeriod: false })
        .where(
          and(
            eq(recurringItem.userId, userId),
            eq(recurringItem.startsPeriod, true),
            ne(recurringItem.id, id),
          ),
        );
    }

    const updates: Partial<typeof recurringItem.$inferInsert> = {};
    if (input.name !== undefined) updates.name = input.name.trim();
    if (input.amountMinor !== undefined) updates.amountMinor = input.amountMinor;
    if (input.currency !== undefined) updates.currency = input.currency;
    if (input.isVariable !== undefined) updates.isVariable = input.isVariable;
    if (input.startsPeriod !== undefined)
      updates.startsPeriod = input.startsPeriod;
    if (input.intervalUnit !== undefined)
      updates.intervalUnit = input.intervalUnit;
    if (input.intervalCount !== undefined)
      updates.intervalCount = input.intervalCount;

    // F6: Never reset anchorDay when nextDueDate is unchanged.
    if (input.nextDueDate !== undefined) {
      updates.nextDueDate = input.nextDueDate;
      if (
        input.nextDueDate !== existing.nextDueDate &&
        input.anchorDay === undefined
      ) {
        updates.anchorDay = Number(input.nextDueDate.slice(8, 10));
      }
    }
    if (input.anchorDay !== undefined) updates.anchorDay = input.anchorDay;
    if (input.defaultAccountId !== undefined)
      updates.defaultAccountId = input.defaultAccountId;
    if (input.categoryId !== undefined) updates.categoryId = input.categoryId;
    if (input.active !== undefined) updates.active = input.active;

    if (Object.keys(updates).length === 0) {
      return { ok: true as const, item: existing };
    }

    const [updated] = await tx
      .update(recurringItem)
      .set(updates)
      .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
      .returning();

    return { ok: true as const, item: updated };
  });
}

export async function deleteRecurringItem(
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(recurringItem)
    .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
    .returning({ id: recurringItem.id });
  return deleted.length > 0;
}

export type SalaryPaydayExecutor = (params: {
  tx: DbOrTx;
  userId: string;
  homeCurrency: string;
  timeZone: string | null;
  activeCurrencies: readonly string[];
  minimumMonthlySavingMinor: number;
  salaryTransactionId: string;
  salaryAccountCurrency: string;
  salaryAccountCustomRate: string | null;
  salaryAccountIncludeInSpendable: boolean;
  salaryAmountAccountMinor: number;
  occurredOn: string;
  nextSalaryDueDateAfterAdvance: string;
  insertSalaryTxAndAdvance: () => Promise<RecurringItemRow>;
}) => Promise<
  | { ok: true; snapshot: PaydayPlanSnapshot; updatedItem: RecurringItemRow }
  | { ok: false; status: number; code?: string; error: string }
>;

/**
 * Atomically confirms a recurring occurrence ("Paid" / "Received"), creating
 * the linked expense or income transaction and advancing `nextDueDate`.
 * F1:
 * - `occurrenceDate` is required.
 * - Locks the recurring item row FOR UPDATE inside one transaction.
 * - Exact replay of an already recorded confirm returns 200 idempotently
 *   (without applying `updateFutureAmount`).
 * - Otherwise requires `occurrenceDate === item.nextDueDate`, else 409.
 * - Handles concurrent item/category deletion with 404/409 instead of 500.
 * Milestone 4:
 * - If `item.kind === "income" && item.startsPeriod` and `onSalaryPayday` is
 *   provided, computes sweep + floor + new period atomically BEFORE inserting
 *   the salary income transaction (and inserts the period + pot entries in the
 *   same transaction).
 */
export async function confirmRecurringOccurrence(
  userId: string,
  id: string,
  input: ConfirmRecurringInput,
  options?: {
    onSalaryPayday?: SalaryPaydayExecutor;
    loadExistingPaydayPlan?: (
      tx: DbOrTx,
      userId: string,
      salaryTransactionId: string,
    ) => Promise<PaydayPlanSnapshot | null>;
  },
): Promise<
  | {
      ok: true;
      idempotentReplay: boolean;
      item: RecurringItemRow;
      transaction: TransactionWithDetails;
      paydayPlan: PaydayPlanSnapshot | null;
    }
  | { ok: false; status: number; code?: string; error: string }
> {
  if (!isBoundedIsoDate(input.occurrenceDate)) {
    return { ok: false, status: 400, error: "Invalid occurrence date" };
  }

  // I6: Prefetch any needed daily exchange rates BEFORE opening the DB transaction,
  // so the payday transaction never needs a second pool connection or outbound fetch.
  if (options?.onSalaryPayday) {
    const preSettings = await getOrCreateUserSettings(userId);
    const currenciesNeeded = await getUserCurrenciesNeedingDailyRates(
      userId,
      preSettings.homeCurrency,
      preSettings.activeCurrencies,
    );
    if (currenciesNeeded.length > 0) {
      await getRatesToHome(preSettings.homeCurrency, currenciesNeeded);
    }
  }

  try {
    const txResult = await db.transaction(async (tx) => {
      const settings = await lockUserSettingsTx(tx, userId);
      const todayIso = getTodayInTimeZone(settings.timezone);
      const occurredOn = input.occurredOn ?? todayIso;
      if (!isBoundedIsoDate(occurredOn)) {
        return {
          ok: false as const,
          status: 400,
          error: "Invalid payment date",
        };
      }
      if (occurredOn > todayIso) {
        return {
          ok: false as const,
          status: 400,
          error: "Future-dated transactions are not allowed",
        };
      }

      // Lock recurring item row FOR UPDATE (F1).
      const [item] = await tx
        .select()
        .from(recurringItem)
        .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
        .for("update");

      if (!item) {
        return {
          ok: false as const,
          status: 404,
          code: "NOT_FOUND",
          error: "Recurring item not found",
        };
      }

      // Check idempotent replay for this exact (item, occurrenceDate) FIRST.
      const [existingTx] = await tx
        .select({ id: transaction.id })
        .from(transaction)
        .where(
          and(
            eq(transaction.userId, userId),
            eq(transaction.recurringItemId, item.id),
            eq(transaction.recurringOccurrenceDate, input.occurrenceDate),
            isNull(transaction.deletedAt),
          ),
        )
        .limit(1);

      if (existingTx) {
        // N4: Look up the immutable payday snapshot by salaryTransactionId regardless of later edits to item.startsPeriod.
        const existingPayday = options?.loadExistingPaydayPlan
          ? await options.loadExistingPaydayPlan(tx, userId, existingTx.id)
          : null;
        return {
          ok: true as const,
          idempotentReplay: true,
          item,
          transactionId: existingTx.id,
          paydayPlan: existingPayday,
        };
      }

      // I1: Reject confirm on a paused (inactive) recurring item after replay check.
      if (!item.active) {
        return {
          ok: false as const,
          status: 409,
          code: "ITEM_INACTIVE",
          error: "This recurring item is paused. Resume it before confirming.",
        };
      }

      // Must match item's current nextDueDate; otherwise stale sheet -> 409.
      if (input.occurrenceDate !== item.nextDueDate) {
        return {
          ok: false as const,
          status: 409,
          code: "STALE_OCCURRENCE",
          error:
            "This occurrence is no longer the next due date. Refresh and try again.",
        };
      }

      // Lock account row FOR UPDATE (F11).
      const [account] = await tx
        .select()
        .from(financialAccount)
        .where(
          and(
            eq(financialAccount.userId, userId),
            eq(financialAccount.id, input.accountId),
          ),
        )
        .for("update");

      if (!account) {
        return {
          ok: false as const,
          status: 404,
          code: "ACCOUNT_NOT_FOUND",
          error: "Account not found",
        };
      }

      // I4: Recurring confirms must reference active accounts.
      if (account.archived) {
        return {
          ok: false as const,
          status: 400,
          code: "ACCOUNT_ARCHIVED",
          error: "Cannot confirm a recurring item on an archived account",
        };
      }

      // Verify category still exists if set (handle concurrent category delete with 409).
      if (item.categoryId) {
        const [cat] = await tx
          .select({ id: category.id })
          .from(category)
          .where(
            and(
              eq(category.userId, userId),
              eq(category.id, item.categoryId),
            ),
          )
          .limit(1);
        if (!cat) {
          return {
            ok: false as const,
            status: 409,
            code: "CATEGORY_DELETED",
            error: "The item's category was deleted",
          };
        }
      }

      let nextDueDate: string;
      try {
        nextDueDate = advanceDueDate(item.nextDueDate, {
          intervalUnit: item.intervalUnit,
          intervalCount: item.intervalCount,
          anchorDay: item.anchorDay,
        });
      } catch {
        return {
          ok: false as const,
          status: 400,
          code: "DATE_OUT_OF_RANGE",
          error: "Next due date would exceed supported date range (2000-2100)",
        };
      }

      const txType = item.kind === "income" ? "income" : "expense";
      const isCrossCurrency = item.currency !== account.currency;
      const baseAmountMinor = isCrossCurrency
        ? (input.originalAmountMinor ?? item.amountMinor)
        : input.amountMinor;

      const newTxId = crypto.randomUUID();

      const insertSalaryTxAndAdvance = async (): Promise<RecurringItemRow> => {
        await tx.insert(transaction).values({
          id: newTxId,
          userId,
          accountId: account.id,
          type: txType,
          amountMinor: input.amountMinor,
          currency: account.currency,
          categoryId: item.categoryId,
          occurredOn,
          occurredAt: new Date(),
          note: input.note?.trim() || item.name,
          destinationAccountId: null,
          destinationAmountMinor: null,
          exchangeRate: null,
          originalAmountMinor: isCrossCurrency ? baseAmountMinor : null,
          originalCurrency: isCrossCurrency ? item.currency : null,
          recurringItemId: item.id,
          recurringOccurrenceDate: input.occurrenceDate,
        });

        await verifyAccountsBalanceSafeTx(tx, userId, settings.homeCurrency, [
          account,
        ]);

        const nextUpdates: Partial<typeof recurringItem.$inferInsert> = {
          lastPaidDate: occurredOn,
          nextDueDate,
        };

        if (input.updateFutureAmount) {
          nextUpdates.amountMinor = baseAmountMinor;
        }

        const [updatedItemRow] = await tx
          .update(recurringItem)
          .set(nextUpdates)
          .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
          .returning();

        return updatedItemRow;
      };

      // Milestone 4 + N2: if this is the salary item, execute payday atomically
      // (pre-salary sweep -> insert salary & advance -> post-salary snapshot).
      let paydayPlan: PaydayPlanSnapshot | null = null;
      let updatedItem: RecurringItemRow;
      if (
        item.kind === "income" &&
        item.startsPeriod &&
        options?.onSalaryPayday
      ) {
        const paydayRes = await options.onSalaryPayday({
          tx,
          userId,
          homeCurrency: settings.homeCurrency,
          timeZone: settings.timezone,
          activeCurrencies: settings.activeCurrencies,
          minimumMonthlySavingMinor: settings.minimumMonthlySavingMinor,
          salaryTransactionId: newTxId,
          salaryAccountCurrency: account.currency,
          salaryAccountCustomRate: account.customRateToHome,
          salaryAccountIncludeInSpendable: account.includeInSpendable,
          salaryAmountAccountMinor: input.amountMinor,
          occurredOn,
          nextSalaryDueDateAfterAdvance: nextDueDate,
          insertSalaryTxAndAdvance,
        });
        if (!paydayRes.ok) {
          return paydayRes;
        }
        paydayPlan = paydayRes.snapshot;
        updatedItem = paydayRes.updatedItem;
      } else {
        updatedItem = await insertSalaryTxAndAdvance();
      }

      return {
        ok: true as const,
        idempotentReplay: false,
        item: updatedItem,
        transactionId: newTxId,
        paydayPlan,
      };
    });

    if (!txResult.ok) {
      return txResult;
    }

    const hydrated = await getTransactionById(userId, txResult.transactionId);
    if (!hydrated) {
      return {
        ok: false,
        status: 500,
        error: "Failed to load confirmed transaction",
      };
    }

    return {
      ok: true,
      idempotentReplay: txResult.idempotentReplay,
      item: txResult.item,
      transaction: hydrated,
      paydayPlan: txResult.paydayPlan,
    };
  } catch (err) {
    const code = getPgErrorCode(err);
    if (code === "23505") {
      return {
        ok: false,
        status: 409,
        code: "PERIOD_START_DATE_CONFLICT",
        error: "A period already starts on this date",
      };
    }
    if (code === "23503") {
      return {
        ok: false,
        status: 409,
        code: "REFERENCE_CONFLICT",
        error: "Referenced item, account, or category was concurrently removed",
      };
    }
    if (
      err instanceof Error &&
      err.name === "BalanceOverflowRollback"
    ) {
      return {
        ok: false,
        status: 400,
        code: "BALANCE_OVERFLOW",
        error: err.message,
      };
    }
    throw err;
  }
}

/**
 * Skips the current occurrence of a recurring item by advancing `nextDueDate`
 * without creating any transaction.
 * F1: `occurrenceDate` is required and must equal `item.nextDueDate` under
 * a row lock; otherwise returns 409.
 */
export async function skipRecurringOccurrence(
  userId: string,
  id: string,
  occurrenceDate: string,
): Promise<
  | { ok: true; skipped: boolean; item: RecurringItemRow }
  | { ok: false; status: number; code?: string; error: string }
> {
  if (!isBoundedIsoDate(occurrenceDate)) {
    return { ok: false, status: 400, error: "Invalid occurrence date" };
  }

  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(recurringItem)
      .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
      .for("update");

    if (!item) {
      return {
        ok: false as const,
        status: 404,
        code: "NOT_FOUND",
        error: "Recurring item not found",
      };
    }

    if (!canSkipRecurringItem(item)) {
      return {
        ok: false as const,
        status: 409,
        code: "SALARY_CANNOT_BE_SKIPPED",
        error:
          "A salary cannot be skipped. Record it when it arrives, or change its expected date.",
      };
    }

    if (occurrenceDate !== item.nextDueDate) {
      return {
        ok: false as const,
        status: 409,
        code: "STALE_OCCURRENCE",
        error:
          "This occurrence is no longer the next due date. Refresh and try again.",
      };
    }

    let nextDueDate: string;
    try {
      nextDueDate = advanceDueDate(item.nextDueDate, {
        intervalUnit: item.intervalUnit,
        intervalCount: item.intervalCount,
        anchorDay: item.anchorDay,
      });
    } catch {
      return {
        ok: false as const,
        status: 400,
        code: "DATE_OUT_OF_RANGE",
        error: "Next due date would exceed supported date range (2000-2100)",
      };
    }

    const [updated] = await tx
      .update(recurringItem)
      .set({ nextDueDate })
      .where(and(eq(recurringItem.userId, userId), eq(recurringItem.id, id)))
      .returning();

    return { ok: true as const, skipped: true, item: updated };
  });
}

/**
 * Returns the merged "Coming up" list (bills, subscriptions, expected income,
 * credit statement dues, per-purchase credit dues, and certificate end dates)
 * for `days` ahead (default 30), always including overdue items.
 */
export async function listUpcoming(
  userId: string,
  homeCurrency: string,
  options?: {
    days?: number;
    timeZone?: string | null;
    activeCurrencies?: readonly string[];
    preloadedAccounts?: readonly AccountWithComputed[];
    preloadedRecurring?: readonly RecurringItemWithDetails[];
    conn?: DbOrTx;
    cacheOnlyRates?: boolean;
    now?: Date;
  },
): Promise<{ todayIso: string; items: UpcomingItem[] }> {
  const windowDays = Math.min(Math.max(options?.days ?? 30, 1), 365);
  const todayIso = getTodayInTimeZone(options?.timeZone, options?.now);

  const accountsResult = options?.preloadedAccounts
    ? { accounts: options.preloadedAccounts.filter((a) => !a.archived) }
    : await listAccountsWithBalances(userId, homeCurrency, {
        includeArchived: false,
        timeZone: options?.timeZone,
        activeCurrencies: options?.activeCurrencies,
        conn: options?.conn,
        cacheOnlyRates: options?.cacheOnlyRates,
        now: options?.now,
      });

  const { items: recurringList } = options?.preloadedRecurring
    ? { items: [...options.preloadedRecurring] }
    : await listRecurringItems(userId, homeCurrency, {
        timeZone: options?.timeZone,
        activeCurrencies: options?.activeCurrencies,
        preloadedAccounts: accountsResult.accounts,
        conn: options?.conn,
        cacheOnlyRates: options?.cacheOnlyRates,
        now: options?.now,
      });

  const creditStatements: {
    accountId: string;
    accountName: string;
    currency: string;
    statementDueDate: string;
    statementDueMinor: number;
    homeAmountMinor: number | null;
  }[] = [];

  const creditPurchases: {
    accountId: string;
    accountName: string;
    currency: string;
    transactionId: string | null;
    dueDate: string;
    remainingAmountMinor: number;
    homeAmountMinor: number | null;
  }[] = [];

  const certificates: {
    accountId: string;
    accountName: string;
    certificateEndDate: string;
  }[] = [];

  for (const acc of accountsResult.accounts) {
    if (acc.type !== "credit") continue;

    if (acc.certificateEndDate) {
      certificates.push({
        accountId: acc.id,
        accountName: acc.name,
        certificateEndDate: acc.certificateEndDate,
      });
    }

    if (!acc.creditSummary) continue;

    if (
      acc.creditSummary.mode === "statement" &&
      acc.creditSummary.statementDueMinor > 0 &&
      acc.creditSummary.statementDueDate
    ) {
      const homeAmountMinor = acc.effectiveRate
        ? convertMinorUnits(
            acc.creditSummary.statementDueMinor,
            acc.currency,
            homeCurrency,
            acc.effectiveRate.rate,
          )
        : null;
      creditStatements.push({
        accountId: acc.id,
        accountName: acc.name,
        currency: acc.currency,
        statementDueDate: acc.creditSummary.statementDueDate,
        statementDueMinor: acc.creditSummary.statementDueMinor,
        homeAmountMinor,
      });
    } else if (acc.creditSummary.mode === "per_purchase") {
      for (const purchase of acc.creditSummary.openPurchases) {
        const homeAmountMinor = acc.effectiveRate
          ? convertMinorUnits(
              purchase.remainingAmountMinor,
              acc.currency,
              homeCurrency,
              acc.effectiveRate.rate,
            )
          : null;
        creditPurchases.push({
          accountId: acc.id,
          accountName: acc.name,
          currency: acc.currency,
          transactionId: purchase.transactionId,
          dueDate: purchase.dueDate,
          remainingAmountMinor: purchase.remainingAmountMinor,
          homeAmountMinor,
        });
      }
    }
  }

  const items = buildUpcomingItems({
    todayIso,
    windowDays,
    recurring: recurringList.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      nextDueDate: r.nextDueDate,
      expectedAmountMinor: r.expectedAmountMinor,
      currency: r.currency,
      homeAmountMinor: r.homeAmountMinor,
      defaultAccountId: r.defaultAccountId,
      categoryId: r.categoryId,
      isVariable: r.isVariable,
      startsPeriod: r.startsPeriod,
      active: r.active,
    })),
    creditStatements,
    creditPurchases,
    certificates,
  });

  return { todayIso, items };
}
