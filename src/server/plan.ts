import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import {
  defaultIncludeInSpendable,
  type AccountType,
  type CreditBillingMode,
} from "@/domain/accounts";
import {
  addCalendarDays,
  daysInMonth,
  diffCalendarDays,
  formatYmd,
  getTodayInTimeZone,
  isBoundedIsoDate,
  toLocalIsoDateInTimeZone,
} from "@/domain/dates";
import {
  convertMinorUnits,
  convertMinorUnitsRational,
  resolveCurrencyPairRate,
  resolveEffectiveRate,
  type RateQuote,
} from "@/domain/exchange";
import { toSafeInteger } from "@/domain/money";
import {
  computeCatchUpAdjustments,
  computeLateSalaryState,
  computeOverspendGoalDays,
  computePaydaySweepAndFloor,
  computePotAndGoalMetrics,
  computeSafeToSpend,
  computeUsualDailySpend,
  type GoalProjection,
  type LateSalaryState,
  type SafeToSpendBreakdown,
} from "@/domain/plan";
import {
  getAccountDeltasSql,
  listAccountsWithBalances,
  type AccountWithComputed,
} from "./accounts";
import { listCategories } from "./categories";
import { db } from "./db";
import {
  catchUp,
  category,
  financialAccount,
  goal,
  period,
  potEntry,
  recurringItem,
  transaction,
  userSettings,
  type FinancialAccountRow,
  type GoalRow,
  type PeriodRow,
  type PotEntryRow,
  type RecurringItemRow,
  type UserSettingsRow,
} from "./db/schema";
import { getRatesToHome } from "./rates";
import {
  listRecurringItems,
  type PaydayPlanSnapshot,
  type RecurringItemWithDetails,
  type SalaryPaydayExecutor,
} from "./recurring";
import {
  verifyAccountsBalanceSafeTx,
  type TransactionWithDetails,
} from "./transactions";
import { getOrCreateUserSettings, lockUserSettingsTx, type DbOrTx } from "./users";

export interface PlanSummary {
  homeCurrency: string;
  todayIso: string;
  minimumMonthlySavingMinor: number;
  lastCatchUpAt: string | null;
  needsCatchUp: boolean;
  daysSinceLastActivity: number | null;
  safeToSpendMinor: number;
  perDayMinor: number;
  daysUntilSalary: number;
  breakdown: SafeToSpendBreakdown;
  nextSalary: {
    id: string;
    name: string;
    nextDueDate: string;
    amountMinor: number;
    currency: string;
    expectedHomeMinor: number | null;
  } | null;
  lateSalary: LateSalaryState;
  usualDailySpendMinor: number | null;
  overspendGoalDays: number | null;
  pot: {
    balanceMinor: number;
    averageMonthlyGrowthMinor: number;
    entries: PotEntryRow[];
  };
  goal: GoalProjection | null;
  currentPeriod: PeriodRow | null;
  missingRateCurrencies: string[];
}

function computePlanComponents(params: {
  accounts: readonly AccountWithComputed[];
  recurringItems: readonly RecurringItemWithDetails[];
  todayIso: string;
  nextSalaryDateOverride?: string | null;
}): {
  spendableCashMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  salaryItem: RecurringItemWithDetails | null;
  missingRateCurrencies: string[];
} {
  const missing = new Set<string>();

  let spendableCash = BigInt(0);
  let creditOwed = BigInt(0);

  for (const acc of params.accounts) {
    if (acc.archived) continue;
    if (acc.type === "credit") {
      if (acc.balanceHomeMinor === null) {
        missing.add(acc.currency);
      } else if (acc.balanceHomeMinor > 0) {
        creditOwed += BigInt(acc.balanceHomeMinor);
      }
    } else if (acc.includeInSpendable) {
      if (acc.balanceHomeMinor === null) {
        missing.add(acc.currency);
      } else {
        spendableCash += BigInt(acc.balanceHomeMinor);
      }
    }
  }

  const salaryItem =
    params.recurringItems.find(
      (r) => r.kind === "income" && r.active && r.startsPeriod,
    ) ?? null;

  const effectiveSalaryDate =
    params.nextSalaryDateOverride !== undefined
      ? params.nextSalaryDateOverride
      : (salaryItem?.nextDueDate ?? null);

  // Bills due before next expected salary (or overdue/today if salary is late, or within 30 days if no salary item).
  const billsCutoffExclusive =
    effectiveSalaryDate !== null
      ? effectiveSalaryDate > params.todayIso
        ? effectiveSalaryDate
        : addCalendarDays(params.todayIso, 1)
      : addCalendarDays(params.todayIso, 31);

  let billsReserved = BigInt(0);
  let setAsides = BigInt(0);

  for (const item of params.recurringItems) {
    if (!item.active) continue;
    if (item.kind === "bill") {
      if (item.nextDueDate < billsCutoffExclusive) {
        if (item.accountType === "wallet") {
          if (item.walletTopUpHomeMinor !== null) {
            billsReserved += BigInt(Math.max(0, item.walletTopUpHomeMinor));
          } else {
            missing.add(item.currency);
          }
        } else if (item.homeAmountMinor !== null) {
          billsReserved += BigInt(Math.max(0, item.homeAmountMinor));
        } else {
          missing.add(item.currency);
        }
      }
    } else if (item.kind === "subscription" && item.subscriptionMetrics) {
      if (item.subscriptionMetrics.setAsideHomeMinor !== null) {
        setAsides += BigInt(
          Math.max(0, item.subscriptionMetrics.setAsideHomeMinor),
        );
      } else {
        missing.add(item.currency);
      }
    }
  }

  return {
    spendableCashMinor: toSafeInteger(spendableCash, "Spendable cash"),
    billsReservedMinor: toSafeInteger(billsReserved, "Bills reserved"),
    creditOwedMinor: toSafeInteger(creditOwed, "Credit owed"),
    setAsidesMinor: toSafeInteger(setAsides, "Subscription set-asides"),
    salaryItem,
    missingRateCurrencies: Array.from(missing),
  };
}

/**
 * Returns the complete Plan + Home summary in a single server call.
 */
export async function getPlanSummary(userId: string): Promise<PlanSummary> {
  const settings = await getOrCreateUserSettings(userId);
  const homeCurrency = settings.homeCurrency;
  const todayIso = getTodayInTimeZone(settings.timezone);
  const sixtyDaysAgoIso = addCalendarDays(todayIso, -59);

  const [
    accountsResult,
    potEntries,
    periodRows,
    goalRows,
    recentSpendTxs,
    earliestTxRows,
    latestActivityRows,
  ] = await Promise.all([
    listAccountsWithBalances(userId, homeCurrency, {
      includeArchived: false,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    }),
    db
      .select()
      .from(potEntry)
      .where(eq(potEntry.userId, userId))
      .orderBy(desc(potEntry.occurredOn), desc(potEntry.createdAt)),
    db
      .select()
      .from(period)
      .where(eq(period.userId, userId))
      .orderBy(desc(period.startDate), desc(period.createdAt)),
    db.select().from(goal).where(eq(goal.userId, userId)).limit(1),
    db
      .select({
        accountId: transaction.accountId,
        type: transaction.type,
        amountMinor: transaction.amountMinor,
        currency: transaction.currency,
        occurredOn: transaction.occurredOn,
      })
      .from(transaction)
      .where(
        and(
          eq(transaction.userId, userId),
          isNull(transaction.deletedAt),
          or(
            eq(transaction.type, "expense"),
            eq(transaction.type, "adjustment"),
          ),
          gte(transaction.occurredOn, sixtyDaysAgoIso),
          lte(transaction.occurredOn, todayIso),
        ),
      ),
    db
      .select({ occurredOn: transaction.occurredOn })
      .from(transaction)
      .where(and(eq(transaction.userId, userId), isNull(transaction.deletedAt)))
      .orderBy(asc(transaction.occurredOn))
      .limit(1),
    db
      .select({
        occurredOn: transaction.occurredOn,
        createdAt: transaction.createdAt,
      })
      .from(transaction)
      .where(and(eq(transaction.userId, userId), isNull(transaction.deletedAt)))
      .orderBy(desc(transaction.occurredOn), desc(transaction.createdAt))
      .limit(1),
  ]);

  const { items: recurringItems } = await listRecurringItems(
    userId,
    homeCurrency,
    {
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
      preloadedAccounts: accountsResult.accounts,
    },
  );

  const components = computePlanComponents({
    accounts: accountsResult.accounts,
    recurringItems,
    todayIso,
  });

  const goalRow = goalRows[0] ?? null;
  const { potBalanceMinor, averageMonthlyPotGrowthMinor, goalProjection } =
    computePotAndGoalMetrics({
      entries: potEntries.map((e) => ({
        kind: e.kind,
        amountMinor: e.amountMinor,
      })),
      periodCount: periodRows.length,
      minimumMonthlySavingMinor: settings.minimumMonthlySavingMinor,
      goal: goalRow
        ? {
            name: goalRow.name,
            targetAmountMinor: goalRow.targetAmountMinor,
            targetDate: goalRow.targetDate,
          }
        : null,
      todayIso,
    });

  const safeResult = computeSafeToSpend({
    spendableCashMinor: components.spendableCashMinor,
    potBalanceMinor,
    billsReservedMinor: components.billsReservedMinor,
    creditOwedMinor: components.creditOwedMinor,
    setAsidesMinor: components.setAsidesMinor,
    todayIso,
    nextSalaryDate: components.salaryItem?.nextDueDate ?? null,
  });

  // Compute usual daily spend from expenses & Untracked adjustments over last 60 days.
  const accountById = new Map(accountsResult.accounts.map((a) => [a.id, a]));
  const foreignTxCurrencies = Array.from(
    new Set(
      recentSpendTxs
        .map((t) => t.currency)
        .filter((c) => c !== homeCurrency),
    ),
  );
  const txRatesMap =
    foreignTxCurrencies.length > 0
      ? await getRatesToHome(homeCurrency, foreignTxCurrencies)
      : new Map();

  const dailySpendSamples: { occurredOn: string; spendHomeMinor: number }[] =
    [];
  for (const tx of recentSpendTxs) {
    const acc = accountById.get(tx.accountId);
    const isCredit = acc?.type === "credit";
    let spendInAccountMinor = 0;
    if (tx.type === "expense") {
      spendInAccountMinor = tx.amountMinor;
    } else if (tx.type === "adjustment") {
      // Non-credit: negative adjustment = untracked spend; credit: positive adjustment = untracked spend.
      spendInAccountMinor = isCredit ? tx.amountMinor : -tx.amountMinor;
    }
    if (spendInAccountMinor === 0) continue;

    let spendHomeMinor: number | null = null;
    if (tx.currency === homeCurrency) {
      spendHomeMinor = spendInAccountMinor;
    } else {
      const effectiveRate =
        acc?.effectiveRate ??
        resolveEffectiveRate({
          currency: tx.currency,
          homeCurrency,
          customRateToHome: acc?.customRateToHome ?? null,
          dailyRate: txRatesMap.get(tx.currency) ?? null,
        });
      if (effectiveRate) {
        spendHomeMinor = convertMinorUnits(
          spendInAccountMinor,
          tx.currency,
          homeCurrency,
          effectiveRate.rate,
        );
      }
    }
    if (spendHomeMinor !== null) {
      dailySpendSamples.push({
        occurredOn: tx.occurredOn,
        spendHomeMinor,
      });
    }
  }

  const usualDailySpendMinor = computeUsualDailySpend({
    samples: dailySpendSamples,
    earliestHistoryDate: earliestTxRows[0]?.occurredOn ?? null,
    todayIso,
  });

  const lateSalary = computeLateSalaryState({
    nextSalaryDate: components.salaryItem?.nextDueDate ?? null,
    todayIso,
    safeToSpendMinor: safeResult.safeToSpendMinor,
    usualDailySpendMinor,
  });

  const overspendGoalDays = computeOverspendGoalDays(
    safeResult.safeToSpendMinor,
    averageMonthlyPotGrowthMinor,
  );

  // Catch-up nudge: offered when user has accounts and no entry or catch-up for 3+ days.
  let daysSinceLastActivity: number | null = null;
  let needsCatchUp = false;
  if (accountsResult.accounts.length > 0) {
    const latestTxDate = latestActivityRows[0]?.occurredOn ?? null;
    const lastCatchUpDate = settings.lastCatchUpAt
      ? toLocalIsoDateInTimeZone(settings.lastCatchUpAt, settings.timezone)
      : null;
    const latestDate =
      latestTxDate && lastCatchUpDate
        ? latestTxDate > lastCatchUpDate
          ? latestTxDate
          : lastCatchUpDate
        : (latestTxDate ?? lastCatchUpDate);

    if (latestDate) {
      daysSinceLastActivity = Math.max(0, diffCalendarDays(latestDate, todayIso));
      needsCatchUp = daysSinceLastActivity >= 3;
    } else {
      const oldestAcc = accountsResult.accounts[0];
      if (oldestAcc) {
        const createdIso = toLocalIsoDateInTimeZone(
          oldestAcc.createdAt,
          settings.timezone,
        );
        daysSinceLastActivity = Math.max(0, diffCalendarDays(createdIso, todayIso));
        needsCatchUp = daysSinceLastActivity >= 3;
      }
    }
  }

  const missingSet = new Set([
    ...accountsResult.missingRateCurrencies,
    ...components.missingRateCurrencies,
  ]);

  return {
    homeCurrency,
    todayIso,
    minimumMonthlySavingMinor: settings.minimumMonthlySavingMinor,
    lastCatchUpAt: settings.lastCatchUpAt?.toISOString() ?? null,
    needsCatchUp,
    daysSinceLastActivity,
    safeToSpendMinor: safeResult.safeToSpendMinor,
    perDayMinor: safeResult.perDayMinor,
    daysUntilSalary: safeResult.daysUntilSalary,
    breakdown: safeResult.breakdown,
    nextSalary: components.salaryItem
      ? {
          id: components.salaryItem.id,
          name: components.salaryItem.name,
          nextDueDate: components.salaryItem.nextDueDate,
          amountMinor: components.salaryItem.expectedAmountMinor,
          currency: components.salaryItem.currency,
          expectedHomeMinor: components.salaryItem.homeAmountMinor,
        }
      : null,
    lateSalary,
    usualDailySpendMinor,
    overspendGoalDays,
    pot: {
      balanceMinor: potBalanceMinor,
      averageMonthlyGrowthMinor: averageMonthlyPotGrowthMinor,
      entries: potEntries,
    },
    goal: goalProjection,
    currentPeriod: periodRows[0] ?? null,
    missingRateCurrencies: Array.from(missingSet),
  };
}

/**
 * Executes payday sweep + floor + new period creation inside the same DB
 * transaction as confirming the salary recurring item (called BEFORE inserting
 * the salary transaction so pre-salary safe-to-spend is exact).
 */
export const executeSalaryPaydayTx: SalaryPaydayExecutor = async (params) => {
  const {
    tx,
    userId,
    homeCurrency,
    timeZone,
    activeCurrencies,
    minimumMonthlySavingMinor,
    salaryTransactionId,
    salaryAccountCurrency,
    salaryAccountCustomRate,
    salaryAmountAccountMinor,
    occurredOn,
    nextSalaryDueDateAfterAdvance,
  } = params;

  const todayIso = getTodayInTimeZone(timeZone);

  // Load current accounts, deltas, pot entries, existing periods, and recurring items inside tx.
  const [accountRows, deltasMap, potRows, existingPeriods] = await Promise.all([
    tx
      .select()
      .from(financialAccount)
      .where(
        and(
          eq(financialAccount.userId, userId),
          eq(financialAccount.archived, false),
        ),
      ),
    getAccountDeltasSql(userId, undefined, tx),
    tx
      .select({ amountMinor: potEntry.amountMinor })
      .from(potEntry)
      .where(eq(potEntry.userId, userId)),
    tx
      .select({ id: period.id })
      .from(period)
      .where(eq(period.userId, userId))
      .limit(1),
  ]);

  const foreignCurrencies = Array.from(
    new Set([
      ...accountRows
        .filter((a) => a.currency !== homeCurrency && !a.customRateToHome)
        .map((a) => a.currency),
      ...(salaryAccountCurrency !== homeCurrency && !salaryAccountCustomRate
        ? [salaryAccountCurrency]
        : []),
    ]),
  );
  const ratesMap = await getRatesToHome(homeCurrency, foreignCurrencies);
  const dailyQuotes: RateQuote[] = Array.from(ratesMap.values()).map((r) => ({
    base: r.base,
    quote: r.quote,
    rate: r.rate,
  }));

  // Compute pre-salary accounts with balances
  const computedAccounts: AccountWithComputed[] = accountRows.map((acc) => {
    const delta = deltasMap.get(acc.id);
    const txDelta = delta
      ? acc.type === "credit"
        ? delta.credit
        : delta.nonCredit
      : BigInt(0);
    const balanceMinor = toSafeInteger(
      BigInt(acc.openingBalanceMinor) + txDelta,
      "Account balance",
    );
    const effectiveRate = resolveEffectiveRate({
      currency: acc.currency,
      homeCurrency,
      customRateToHome: acc.customRateToHome,
      dailyRate: !acc.customRateToHome
        ? (ratesMap.get(acc.currency) ?? null)
        : null,
    });
    const balanceHomeMinor = effectiveRate
      ? convertMinorUnits(
          balanceMinor,
          acc.currency,
          homeCurrency,
          effectiveRate.rate,
        )
      : null;
    return {
      ...acc,
      balanceMinor,
      balanceHomeMinor,
      effectiveRate,
      creditSummary: null,
    };
  });

  const { items: recurringItems } = await listRecurringItems(
    userId,
    homeCurrency,
    {
      timeZone,
      activeCurrencies,
      preloadedAccounts: computedAccounts,
    },
  );

  // Pre-salary safe-to-spend (before inserting salary)
  const preComponents = computePlanComponents({
    accounts: computedAccounts,
    recurringItems,
    todayIso,
  });

  let currentPotSum = BigInt(0);
  for (const p of potRows) {
    currentPotSum += BigInt(p.amountMinor);
  }
  const currentPotBalanceMinor = toSafeInteger(currentPotSum, "Pot balance");

  const preSafe = computeSafeToSpend({
    spendableCashMinor: preComponents.spendableCashMinor,
    potBalanceMinor: currentPotBalanceMinor,
    billsReservedMinor: preComponents.billsReservedMinor,
    creditOwedMinor: preComponents.creditOwedMinor,
    setAsidesMinor: preComponents.setAsidesMinor,
    todayIso,
    nextSalaryDate: preComponents.salaryItem?.nextDueDate ?? null,
  });

  const { sweepMinor, floorMinor, newPotBalanceMinor } =
    computePaydaySweepAndFloor({
      isFirstPeriod: existingPeriods.length === 0,
      preSalarySafeToSpendMinor: preSafe.safeToSpendMinor,
      currentPotBalanceMinor,
      minimumMonthlySavingMinor,
    });

  // Convert actual salary received to home currency
  let salaryAmountHomeMinor = salaryAmountAccountMinor;
  if (salaryAccountCurrency !== homeCurrency) {
    const salaryRate = resolveCurrencyPairRate({
      fromCurrency: salaryAccountCurrency,
      toCurrency: homeCurrency,
      homeCurrency,
      fromAccount: {
        currency: salaryAccountCurrency,
        customRateToHome: salaryAccountCustomRate,
      },
      dailyRates: dailyQuotes,
    });
    if (salaryRate) {
      salaryAmountHomeMinor = convertMinorUnitsRational(
        salaryAmountAccountMinor,
        salaryAccountCurrency,
        homeCurrency,
        salaryRate.rate,
      );
    }
  }

  // Bills reserved for the NEW period (due before the next salary date after advance)
  const newPeriodComponents = computePlanComponents({
    accounts: computedAccounts,
    recurringItems,
    todayIso,
    nextSalaryDateOverride: nextSalaryDueDateAfterAdvance,
  });

  const [createdPeriod] = await tx
    .insert(period)
    .values({
      userId,
      startDate: occurredOn,
      salaryTransactionId,
      salaryAmountHomeMinor,
      billsReservedMinor: newPeriodComponents.billsReservedMinor,
      creditOwedMinor: newPeriodComponents.creditOwedMinor,
      setAsidesMinor: newPeriodComponents.setAsidesMinor,
      savingMinor: floorMinor,
      sweptMinor: sweepMinor,
    })
    .returning();

  if (sweepMinor !== 0) {
    await tx.insert(potEntry).values({
      userId,
      kind: "sweep",
      amountMinor: sweepMinor,
      occurredOn,
      periodId: createdPeriod.id,
      note: null,
    });
  }

  // Always record the floor entry for the period so adjusting period saving updates it cleanly.
  await tx.insert(potEntry).values({
    userId,
    kind: "floor",
    amountMinor: floorMinor,
    occurredOn,
    periodId: createdPeriod.id,
    note: null,
  });

  const spendableAfterSalary = toSafeInteger(
    BigInt(preComponents.spendableCashMinor) + BigInt(salaryAmountHomeMinor),
    "Spendable after salary",
  );
  const safeAfter = computeSafeToSpend({
    spendableCashMinor: spendableAfterSalary,
    potBalanceMinor: newPotBalanceMinor,
    billsReservedMinor: newPeriodComponents.billsReservedMinor,
    creditOwedMinor: newPeriodComponents.creditOwedMinor,
    setAsidesMinor: newPeriodComponents.setAsidesMinor,
    todayIso,
    nextSalaryDate: nextSalaryDueDateAfterAdvance,
  });

  return {
    period: createdPeriod,
    salaryAmountHomeMinor,
    billsReservedMinor: newPeriodComponents.billsReservedMinor,
    creditOwedMinor: newPeriodComponents.creditOwedMinor,
    setAsidesMinor: newPeriodComponents.setAsidesMinor,
    savingMinor: floorMinor,
    sweptMinor: sweepMinor,
    safeToSpendAfterMinor: safeAfter.safeToSpendMinor,
  };
};

export async function loadExistingPaydayPlanTx(
  tx: DbOrTx,
  userId: string,
  salaryTransactionId: string,
): Promise<PaydayPlanSnapshot | null> {
  const [p] = await tx
    .select()
    .from(period)
    .where(
      and(
        eq(period.userId, userId),
        eq(period.salaryTransactionId, salaryTransactionId),
      ),
    )
    .limit(1);
  if (!p) return null;

  const remainder = toSafeInteger(
    BigInt(p.salaryAmountHomeMinor) -
      BigInt(p.billsReservedMinor) -
      BigInt(p.creditOwedMinor) -
      BigInt(p.setAsidesMinor) -
      BigInt(p.savingMinor),
    "Payday remainder",
  );

  return {
    period: p,
    salaryAmountHomeMinor: p.salaryAmountHomeMinor,
    billsReservedMinor: p.billsReservedMinor,
    creditOwedMinor: p.creditOwedMinor,
    setAsidesMinor: p.setAsidesMinor,
    savingMinor: p.savingMinor,
    sweptMinor: p.sweptMinor,
    safeToSpendAfterMinor: remainder,
  };
}

export async function getPeriodById(
  userId: string,
  periodId: string,
): Promise<PeriodRow | null> {
  const [row] = await db
    .select()
    .from(period)
    .where(and(eq(period.userId, userId), eq(period.id, periodId)))
    .limit(1);
  return row ?? null;
}

export async function updatePeriodSaving(
  userId: string,
  periodId: string,
  savingMinor: number,
): Promise<
  | { ok: true; period: PeriodRow }
  | { ok: false; status: number; error: string }
> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(period)
      .where(and(eq(period.userId, userId), eq(period.id, periodId)))
      .for("update");

    if (!existing) {
      return { ok: false as const, status: 404, error: "Period not found" };
    }

    const [updated] = await tx
      .update(period)
      .set({ savingMinor })
      .where(and(eq(period.userId, userId), eq(period.id, periodId)))
      .returning();

    const [floorEntry] = await tx
      .select()
      .from(potEntry)
      .where(
        and(
          eq(potEntry.userId, userId),
          eq(potEntry.periodId, periodId),
          eq(potEntry.kind, "floor"),
        ),
      )
      .limit(1);

    if (floorEntry) {
      await tx
        .update(potEntry)
        .set({ amountMinor: savingMinor })
        .where(
          and(eq(potEntry.userId, userId), eq(potEntry.id, floorEntry.id)),
        );
    } else {
      await tx.insert(potEntry).values({
        userId,
        kind: "floor",
        amountMinor: savingMinor,
        occurredOn: existing.startDate,
        periodId: existing.id,
        note: null,
      });
    }

    return { ok: true as const, period: updated };
  });
}

export async function listPotEntries(
  userId: string,
): Promise<{ balanceMinor: number; entries: PotEntryRow[] }> {
  const entries = await db
    .select()
    .from(potEntry)
    .where(eq(potEntry.userId, userId))
    .orderBy(desc(potEntry.occurredOn), desc(potEntry.createdAt));

  let sum = BigInt(0);
  for (const e of entries) sum += BigInt(e.amountMinor);
  return { balanceMinor: toSafeInteger(sum, "Pot balance"), entries };
}

export async function getPotEntryById(
  userId: string,
  entryId: string,
): Promise<PotEntryRow | null> {
  const [row] = await db
    .select()
    .from(potEntry)
    .where(and(eq(potEntry.userId, userId), eq(potEntry.id, entryId)))
    .limit(1);
  return row ?? null;
}

export async function createManualPotEntry(
  userId: string,
  input: {
    kind: "manual" | "withdraw";
    amountMinor: number;
    occurredOn?: string;
    note?: string | null;
  },
): Promise<
  | { ok: true; entry: PotEntryRow; balanceMinor: number }
  | { ok: false; status: number; code?: string; error: string }
> {
  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);
    const todayIso = getTodayInTimeZone(settings.timezone);
    const occurredOn = input.occurredOn ?? todayIso;
    if (!isBoundedIsoDate(occurredOn)) {
      return { ok: false as const, status: 400, error: "Invalid date" };
    }
    if (occurredOn > todayIso) {
      return {
        ok: false as const,
        status: 400,
        error: "Future-dated pot entries are not allowed",
      };
    }

    const existingRows = await tx
      .select({ amountMinor: potEntry.amountMinor })
      .from(potEntry)
      .where(eq(potEntry.userId, userId));
    let currentSum = BigInt(0);
    for (const r of existingRows) currentSum += BigInt(r.amountMinor);

    const signedAmount =
      input.kind === "withdraw" ? -input.amountMinor : input.amountMinor;
    const nextSum = currentSum + BigInt(signedAmount);

    if (input.kind === "withdraw" && nextSum < BigInt(0)) {
      return {
        ok: false as const,
        status: 400,
        code: "INSUFFICIENT_POT_BALANCE",
        error: "Withdrawal exceeds current savings pot balance",
      };
    }

    const balanceMinor = toSafeInteger(nextSum, "Pot balance");

    const [created] = await tx
      .insert(potEntry)
      .values({
        userId,
        kind: input.kind,
        amountMinor: signedAmount,
        occurredOn,
        periodId: null,
        note: input.note?.trim() || null,
      })
      .returning();

    return { ok: true as const, entry: created, balanceMinor };
  });
}

export async function deletePotEntry(
  userId: string,
  entryId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(potEntry)
    .where(and(eq(potEntry.userId, userId), eq(potEntry.id, entryId)))
    .returning({ id: potEntry.id });
  return deleted.length > 0;
}

export async function getGoal(userId: string): Promise<GoalRow | null> {
  const [row] = await db
    .select()
    .from(goal)
    .where(eq(goal.userId, userId))
    .limit(1);
  return row ?? null;
}

export async function upsertGoal(
  userId: string,
  input: { name: string; targetAmountMinor: number; targetDate: string },
): Promise<GoalRow> {
  const [saved] = await db
    .insert(goal)
    .values({
      userId,
      name: input.name.trim(),
      targetAmountMinor: input.targetAmountMinor,
      targetDate: input.targetDate,
    })
    .onConflictDoUpdate({
      target: goal.userId,
      set: {
        name: input.name.trim(),
        targetAmountMinor: input.targetAmountMinor,
        targetDate: input.targetDate,
      },
    })
    .returning();
  return saved;
}

export async function deleteGoal(userId: string): Promise<boolean> {
  const deleted = await db
    .delete(goal)
    .where(eq(goal.userId, userId))
    .returning({ userId: goal.userId });
  return deleted.length > 0;
}

export interface CatchUpInput {
  id: string;
  occurredOn?: string;
  accounts: {
    accountId: string;
    enteredBalanceMinor: number;
  }[];
  namedSpends?: {
    accountId: string;
    amountMinor: number;
    categoryId?: string | null;
    note?: string | null;
  }[];
}

export async function executeCatchUp(
  userId: string,
  input: CatchUpInput,
): Promise<
  | {
      ok: true;
      idempotentReplay: boolean;
      transactions: TransactionWithDetails[];
      lastCatchUpAt: string;
    }
  | { ok: false; status: number; code?: string; error: string }
> {
  // Ensure default categories (including system Untracked) exist before transaction.
  const allCategories = await listCategories(userId);
  const untrackedCategory = allCategories.find(
    (c) => c.kind === "expense" && c.isSystem,
  );
  if (!untrackedCategory) {
    return {
      ok: false,
      status: 500,
      error: "System Untracked category not found",
    };
  }

  try {
    return await db.transaction(async (tx) => {
      const settings = await lockUserSettingsTx(tx, userId);
      const todayIso = getTodayInTimeZone(settings.timezone);
      const occurredOn = input.occurredOn ?? todayIso;
      if (!isBoundedIsoDate(occurredOn)) {
        return { ok: false as const, status: 400, error: "Invalid catch-up date" };
      }
      if (occurredOn > todayIso) {
        return {
          ok: false as const,
          status: 400,
          error: "Future-dated catch-up is not allowed",
        };
      }

      // Idempotency check by client-generated catch-up id.
      const [existingCatchUp] = await tx
        .select()
        .from(catchUp)
        .where(and(eq(catchUp.userId, userId), eq(catchUp.id, input.id)))
        .limit(1);

      if (existingCatchUp) {
        const existingTxs = await tx
          .select()
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              eq(transaction.catchUpId, input.id),
              isNull(transaction.deletedAt),
            ),
          )
          .orderBy(asc(transaction.createdAt), asc(transaction.id));

        const accs = await tx
          .select({
            id: financialAccount.id,
            name: financialAccount.name,
            currency: financialAccount.currency,
          })
          .from(financialAccount)
          .where(eq(financialAccount.userId, userId));
        const accMap = new Map(accs.map((a) => [a.id, a]));
        const catMap = new Map(allCategories.map((c) => [c.id, c]));

        const hydrated: TransactionWithDetails[] = existingTxs.map((r) => {
          const acc = accMap.get(r.accountId);
          const cat = r.categoryId ? catMap.get(r.categoryId) : undefined;
          return {
            ...r,
            accountName: acc?.name ?? "",
            destinationAccountName: null,
            destinationCurrency: null,
            categoryName: cat?.name ?? null,
            categoryIcon: cat?.icon ?? null,
            categoryIsSystem: cat?.isSystem ?? false,
          };
        });

        return {
          ok: true as const,
          idempotentReplay: true,
          transactions: hydrated,
          lastCatchUpAt: (
            settings.lastCatchUpAt ?? existingCatchUp.createdAt
          ).toISOString(),
        };
      }

      const namedSpends = input.namedSpends ?? [];
      const uniqueAccountIds = Array.from(
        new Set([
          ...input.accounts.map((a) => a.accountId),
          ...namedSpends.map((s) => s.accountId),
        ]),
      );

      if (uniqueAccountIds.length === 0) {
        return {
          ok: false as const,
          status: 400,
          error: "At least one account must be provided",
        };
      }

      // Lock all referenced accounts in deterministic order.
      const lockedAccounts = await tx
        .select()
        .from(financialAccount)
        .where(
          and(
            eq(financialAccount.userId, userId),
            inArray(financialAccount.id, uniqueAccountIds),
          ),
        )
        .orderBy(asc(financialAccount.id))
        .for("update");

      if (lockedAccounts.length !== uniqueAccountIds.length) {
        return {
          ok: false as const,
          status: 404,
          error: "One or more accounts were not found",
        };
      }

      const accountMap = new Map(lockedAccounts.map((a) => [a.id, a]));

      // Validate named spend categories
      const catIds = Array.from(
        new Set(
          namedSpends
            .map((s) => s.categoryId)
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const validCats =
        catIds.length > 0
          ? await tx
              .select({ id: category.id, kind: category.kind })
              .from(category)
              .where(
                and(eq(category.userId, userId), inArray(category.id, catIds)),
              )
          : [];
      const validCatMap = new Map(validCats.map((c) => [c.id, c]));
      for (const spend of namedSpends) {
        if (spend.categoryId) {
          const c = validCatMap.get(spend.categoryId);
          if (!c) {
            return { ok: false as const, status: 404, error: "Category not found" };
          }
          if (c.kind !== "expense") {
            return {
              ok: false as const,
              status: 400,
              error: "Named spend category must be an expense category",
            };
          }
        }
      }

      const deltas = await getAccountDeltasSql(userId, uniqueAccountIds, tx);

      const catchUpInputs = input.accounts.map((entry) => {
        const acc = accountMap.get(entry.accountId)!;
        const delta = deltas.get(acc.id);
        const txDelta = delta
          ? acc.type === "credit"
            ? delta.credit
            : delta.nonCredit
          : BigInt(0);
        const calculatedBalanceMinor = toSafeInteger(
          BigInt(acc.openingBalanceMinor) + txDelta,
          "Calculated balance",
        );
        return {
          accountId: acc.id,
          type: acc.type,
          calculatedBalanceMinor,
          enteredBalanceMinor: entry.enteredBalanceMinor,
        };
      });

      const adjustments = computeCatchUpAdjustments(
        catchUpInputs,
        namedSpends.map((s) => ({
          accountId: s.accountId,
          amountMinor: s.amountMinor,
          categoryId: s.categoryId ?? null,
          note: s.note ?? null,
        })),
      );

      await tx.insert(catchUp).values({
        id: input.id,
        userId,
        occurredOn,
      });

      const now = new Date();
      const createdRows: (typeof transaction.$inferSelect)[] = [];

      // Insert named spends as normal expense transactions
      for (const spend of namedSpends) {
        const acc = accountMap.get(spend.accountId)!;
        const [inserted] = await tx
          .insert(transaction)
          .values({
            id: crypto.randomUUID(),
            userId,
            accountId: acc.id,
            type: "expense",
            amountMinor: spend.amountMinor,
            currency: acc.currency,
            categoryId: spend.categoryId ?? null,
            occurredOn,
            occurredAt: now,
            note: spend.note?.trim() || null,
            catchUpId: input.id,
          })
          .returning();
        createdRows.push(inserted);
      }

      // Insert Untracked adjustment transactions for non-zero remaining gaps
      for (const adj of adjustments) {
        const acc = accountMap.get(adj.accountId)!;
        const [inserted] = await tx
          .insert(transaction)
          .values({
            id: crypto.randomUUID(),
            userId,
            accountId: acc.id,
            type: "adjustment",
            amountMinor: adj.adjustmentAmountMinor,
            currency: acc.currency,
            categoryId: untrackedCategory.id,
            occurredOn,
            occurredAt: now,
            note: null,
            catchUpId: input.id,
          })
          .returning();
        createdRows.push(inserted);
      }

      await verifyAccountsBalanceSafeTx(
        tx,
        userId,
        settings.homeCurrency,
        lockedAccounts,
      );

      await tx
        .update(userSettings)
        .set({ lastCatchUpAt: now })
        .where(eq(userSettings.userId, userId));

      const catMap = new Map(allCategories.map((c) => [c.id, c]));
      const hydrated: TransactionWithDetails[] = createdRows.map((r) => {
        const acc = accountMap.get(r.accountId);
        const cat = r.categoryId ? catMap.get(r.categoryId) : undefined;
        return {
          ...r,
          accountName: acc?.name ?? "",
          destinationAccountName: null,
          destinationCurrency: null,
          categoryName: cat?.name ?? null,
          categoryIcon: cat?.icon ?? null,
          categoryIsSystem: cat?.isSystem ?? false,
        };
      });

      return {
        ok: true as const,
        idempotentReplay: false,
        transactions: hydrated,
        lastCatchUpAt: now.toISOString(),
      };
    });
  } catch (err) {
    if (err instanceof Error && err.name === "BalanceOverflowRollback") {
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

export interface OnboardingInput {
  accounts: {
    name: string;
    type: AccountType;
    currency: string;
    openingBalanceMinor: number;
    includeInSpendable?: boolean;
    creditBillingMode?: CreditBillingMode | null;
    creditDueDay?: number | null;
  }[];
  salary: {
    name?: string;
    amountMinor: number;
    currency: string;
    usualDay: number;
    receivingAccountIndex: number;
  };
  minimumMonthlySavingMinor: number;
  goal?: {
    name: string;
    targetAmountMinor: number;
    targetDate: string;
  } | null;
}

function computeNextDueDateForDay(todayIso: string, usualDay: number): string {
  const year = Number(todayIso.slice(0, 4));
  const month = Number(todayIso.slice(5, 7));
  const todayDay = Number(todayIso.slice(8, 10));

  const thisMonthClamped = Math.min(usualDay, daysInMonth(year, month));
  if (thisMonthClamped >= todayDay) {
    return formatYmd(year, month, thisMonthClamped);
  }
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextClamped = Math.min(usualDay, daysInMonth(nextYear, nextMonth));
  return formatYmd(nextYear, nextMonth, nextClamped);
}

export async function completeOnboarding(
  userId: string,
  input: OnboardingInput,
): Promise<
  | {
      ok: true;
      accounts: FinancialAccountRow[];
      salaryItem: RecurringItemRow;
      settings: UserSettingsRow;
      goal: GoalRow | null;
    }
  | { ok: false; status: number; code?: string; error: string }
> {
  if (
    input.salary.receivingAccountIndex < 0 ||
    input.salary.receivingAccountIndex >= input.accounts.length
  ) {
    return {
      ok: false,
      status: 400,
      error: "Receiving account index is out of range",
    };
  }

  const categories = await listCategories(userId);
  const salaryCategory =
    categories.find((c) => c.kind === "income" && c.name === "Salary") ??
    categories.find((c) => c.kind === "income") ??
    null;

  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);
    const activeSet = new Set(settings.activeCurrencies);

    for (const acc of input.accounts) {
      if (!activeSet.has(acc.currency)) {
        return {
          ok: false as const,
          status: 400,
          code: "INACTIVE_CURRENCY",
          error: `Currency ${acc.currency} is not enabled`,
        };
      }
    }
    if (!activeSet.has(input.salary.currency)) {
      return {
        ok: false as const,
        status: 400,
        code: "INACTIVE_CURRENCY",
        error: `Currency ${input.salary.currency} is not enabled`,
      };
    }

    const createdAccounts: FinancialAccountRow[] = [];
    for (let i = 0; i < input.accounts.length; i++) {
      const acc = input.accounts[i];
      const isCredit = acc.type === "credit";
      const billingMode = isCredit ? (acc.creditBillingMode ?? "statement") : null;
      const includeInSpendable =
        acc.includeInSpendable ??
        defaultIncludeInSpendable(acc.type, acc.currency, settings.homeCurrency);

      const [created] = await tx
        .insert(financialAccount)
        .values({
          userId,
          name: acc.name.trim(),
          type: acc.type,
          currency: acc.currency,
          openingBalanceMinor: acc.openingBalanceMinor,
          includeInSpendable,
          sortOrder: i,
          creditBillingMode: billingMode,
          creditDueDay:
            isCredit && billingMode === "statement"
              ? (acc.creditDueDay ?? 25)
              : null,
          creditDueAfterDays:
            isCredit && billingMode === "per_purchase" ? 30 : null,
        })
        .returning();
      createdAccounts.push(created);
    }

    const receivingAccount = createdAccounts[input.salary.receivingAccountIndex];
    const todayIso = getTodayInTimeZone(settings.timezone);
    const nextDueDate = computeNextDueDateForDay(
      todayIso,
      input.salary.usualDay,
    );

    // Ensure no other active salary item conflicts with the unique partial index.
    await tx
      .update(recurringItem)
      .set({ startsPeriod: false })
      .where(
        and(
          eq(recurringItem.userId, userId),
          eq(recurringItem.startsPeriod, true),
        ),
      );

    const [salaryItem] = await tx
      .insert(recurringItem)
      .values({
        userId,
        kind: "income",
        name: input.salary.name?.trim() || "Salary",
        amountMinor: input.salary.amountMinor,
        currency: input.salary.currency,
        isVariable: false,
        startsPeriod: true,
        intervalUnit: "month",
        intervalCount: 1,
        anchorDay: input.salary.usualDay,
        nextDueDate,
        defaultAccountId: receivingAccount.id,
        categoryId: salaryCategory?.id ?? null,
        active: true,
      })
      .returning();

    const [updatedSettings] = await tx
      .update(userSettings)
      .set({
        minimumMonthlySavingMinor: input.minimumMonthlySavingMinor,
      })
      .where(eq(userSettings.userId, userId))
      .returning();

    let savedGoal: GoalRow | null = null;
    if (input.goal) {
      const [g] = await tx
        .insert(goal)
        .values({
          userId,
          name: input.goal.name.trim(),
          targetAmountMinor: input.goal.targetAmountMinor,
          targetDate: input.goal.targetDate,
        })
        .onConflictDoUpdate({
          target: goal.userId,
          set: {
            name: input.goal.name.trim(),
            targetAmountMinor: input.goal.targetAmountMinor,
            targetDate: input.goal.targetDate,
          },
        })
        .returning();
      savedGoal = g;
    }

    return {
      ok: true as const,
      accounts: createdAccounts,
      salaryItem,
      settings: updatedSettings,
      goal: savedGoal,
    };
  });
}
