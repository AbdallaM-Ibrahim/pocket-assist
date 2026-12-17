import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import {
  defaultIncludeInSpendable,
  type AccountType,
  type CreditBillingMode,
  type TransactionType,
} from "@/domain/accounts";
import {
  addCalendarDays,
  diffCalendarDays,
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
import { MAX_AMOUNT_MINOR, toSafeInteger } from "@/domain/money";
import {
  assembleSafeToSpendInputs,
  buildPaydayReceipt,
  computeCatchUpAdjustments,
  computeLateSalaryState,
  computeOverspendGoalDays,
  computePaydaySalaryContributionMinor,
  computePaydaySpendableBeforeMinor,
  computePaydaySweepAndFloor,
  computePotAndGoalMetrics,
  computeSafeToSpend,
  computeUsualDailySpendDetailed,
  validateCatchUpNamedSpends,
  type GoalProjection,
  type LateSalaryState,
  type PlanAccountInput,
  type PlanRecurringInput,
  type SafeToSpendBreakdown,
} from "@/domain/plan";
import {
  computeFirstDueDateForDay,
  type SubscriptionBurnTotals,
  type UpcomingItem,
} from "@/domain/recurring";
import {
  getAccountDeltasSql,
  getUserCurrenciesNeedingDailyRates,
  listAccountsWithBalances,
  type AccountOption,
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
  type CategoryRow,
  type FinancialAccountRow,
  type GoalRow,
  type PeriodRow,
  type PotEntryRow,
  type RecurringItemRow,
  type UserSettingsRow,
} from "./db/schema";
import { getDailyRate, getRatesToHome, type StoredRateInfo } from "./rates";
import {
  listRecurringItems,
  listUpcoming,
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
  perDayMinor: number | null;
  daysUntilSalary: number | null;
  incomplete: boolean;
  missingRatePairs: string[];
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
  usualDailySpendIncomplete: boolean;
  usualDailySpendMissingRatePairs: string[];
  overspendGoalDays: number | null;
  pot: {
    balanceMinor: number;
    investedTotalMinor: number;
    averageMonthlyGrowthMinor: number;
    entries: PotEntryRow[];
  };
  goal: GoalProjection | null;
  currentPeriod: PeriodRow | null;
  missingRateCurrencies: string[];
}

export interface PlanPageData {
  settings: UserSettingsRow;
  plan: PlanSummary;
  upcomingItems: UpcomingItem[];
  recurringItems: RecurringItemWithDetails[];
  subscriptionBurn: SubscriptionBurnTotals;
  accounts: AccountWithComputed[];
  activeAccountOptions: AccountOption[];
  categories: CategoryRow[];
  rates: StoredRateInfo[];
}

export interface TransactionPreviewInput {
  accountId: string;
  type: Exclude<TransactionType, "adjustment">;
  amountMinor: number;
  occurredOn?: string;
  destinationAccountId?: string | null;
  destinationAmountMinor?: number | null;
}

export interface TransactionPreviewResult {
  currentSafeToSpendMinor: number;
  safeToSpendAfterMinor: number;
  incomplete: boolean;
  missingRatePairs: string[];
}

/**
 * Prefetches daily exchange rates for a user's active foreign currencies
 * BEFORE opening any read-only or write DB transaction (I6, N8).
 */
async function prefetchPlanRates(
  userId: string,
  settings: Pick<UserSettingsRow, "homeCurrency" | "activeCurrencies">,
): Promise<void> {
  const currenciesNeeded = await getUserCurrenciesNeedingDailyRates(
    userId,
    settings.homeCurrency,
    settings.activeCurrencies,
  );
  if (currenciesNeeded.length > 0) {
    await getRatesToHome(settings.homeCurrency, currenciesNeeded);
  }
}

/**
 * Hydrates a PeriodRow's `salaryAmountHomeMinor` from its linked salary
 * transaction and receiving account (I1, N2), so editing the salary transaction
 * is immediately reflected instead of reading a stale copy.
 */
async function hydratePeriodLiveSalaryTx(
  conn: DbOrTx,
  userId: string,
  p: PeriodRow,
  homeCurrency: string,
  dailyQuotes: readonly RateQuote[],
): Promise<PeriodRow> {
  if (!p.salaryTransactionId) {
    return p;
  }

  const [salaryTx] = await conn
    .select({
      amountMinor: transaction.amountMinor,
      currency: transaction.currency,
      accountId: transaction.accountId,
    })
    .from(transaction)
    .where(
      and(
        eq(transaction.userId, userId),
        eq(transaction.id, p.salaryTransactionId),
        isNull(transaction.deletedAt),
      ),
    )
    .limit(1);

  if (!salaryTx) {
    return p;
  }

  const [acc] = await conn
    .select({
      currency: financialAccount.currency,
      customRateToHome: financialAccount.customRateToHome,
      includeInSpendable: financialAccount.includeInSpendable,
    })
    .from(financialAccount)
    .where(
      and(
        eq(financialAccount.userId, userId),
        eq(financialAccount.id, salaryTx.accountId),
      ),
    )
    .limit(1);

  if (!acc) {
    return p;
  }

  let liveSalaryHomeMinor: number;
  if (!acc.includeInSpendable) {
    liveSalaryHomeMinor = 0;
  } else if (salaryTx.currency === homeCurrency) {
    liveSalaryHomeMinor = salaryTx.amountMinor;
  } else {
    const rate = resolveCurrencyPairRate({
      fromCurrency: salaryTx.currency,
      toCurrency: homeCurrency,
      homeCurrency,
      fromAccount: acc,
      dailyRates: dailyQuotes,
    });
    liveSalaryHomeMinor = rate
      ? convertMinorUnitsRational(
          salaryTx.amountMinor,
          salaryTx.currency,
          homeCurrency,
          rate.rate,
        )
      : p.salaryAmountHomeMinor;
  }

  if (liveSalaryHomeMinor === p.salaryAmountHomeMinor) {
    return p;
  }

  return {
    ...p,
    salaryAmountHomeMinor: liveSalaryHomeMinor,
  };
}

function buildSnapshotFromPeriod(
  p: PeriodRow,
  originalSalary?: { amountMinor: number; currency: string } | null,
): PaydayPlanSnapshot {
  const receipt = buildPaydayReceipt({
    spendableBeforeMinor: p.spendableBeforeMinor,
    salaryAmountHomeMinor: p.salaryAmountHomeMinor,
    salaryOriginalAmountMinor: originalSalary?.amountMinor ?? null,
    salaryOriginalCurrency: originalSalary?.currency ?? null,
    billsReservedMinor: p.billsReservedMinor,
    creditOwedMinor: p.creditOwedMinor,
    setAsidesMinor: p.setAsidesMinor,
    savingMinor: p.savingMinor,
    sweptMinor: p.sweptMinor,
    safeToSpendAfterMinor: p.safeToSpendAfterMinor,
    safeToSpendAfterIncomplete: p.safeToSpendAfterIncomplete,
  });

  return {
    period: p,
    spendableBeforeMinor: receipt.spendableBeforeMinor,
    salaryAmountHomeMinor: receipt.salaryAmountHomeMinor,
    salaryOriginalAmountMinor: receipt.salaryOriginalAmountMinor,
    salaryOriginalCurrency: receipt.salaryOriginalCurrency,
    billsReservedMinor: receipt.billsReservedMinor,
    creditOwedMinor: receipt.creditOwedMinor,
    setAsidesMinor: receipt.setAsidesMinor,
    savingMinor: receipt.savingMinor,
    sweptMinor: receipt.sweptMinor,
    safeToSpendAfterMinor: receipt.safeToSpendAfterMinor,
    safeToSpendAfterIncomplete: receipt.safeToSpendAfterIncomplete,
    sweepSkippedIncomplete: p.sweepSkippedIncomplete,
    missingRatePairs: p.missingRatePairs,
  };
}

/**
 * Core single-transaction plan snapshot reader (I6, N4, N5, N6, N7, N8, N9, N10).
 * Reads ALL inputs from `conn` using cached exchange rates only (never hits the
 * network or a second pool connection).
 */
async function computePlanSnapshotTx(
  conn: DbOrTx,
  userId: string,
  settings: UserSettingsRow,
  options?: {
    nextSalaryDateOverride?: string | null;
    includeUpcoming?: boolean;
  },
): Promise<{
  summary: PlanSummary;
  accounts: AccountWithComputed[];
  recurringItems: RecurringItemWithDetails[];
  subscriptionBurn: SubscriptionBurnTotals;
  upcomingItems: UpcomingItem[];
  rates: StoredRateInfo[];
  dailyQuotes: RateQuote[];
}> {
  const homeCurrency = settings.homeCurrency;
  const todayIso = getTodayInTimeZone(settings.timezone);
  const sixtyDaysAgoIso = addCalendarDays(todayIso, -59);

  // N7: Include archived accounts so usual daily spend reads their type & custom rate.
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
      includeArchived: true,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
      conn,
      cacheOnlyRates: true,
    }),
    conn
      .select()
      .from(potEntry)
      .where(eq(potEntry.userId, userId))
      .orderBy(desc(potEntry.occurredOn), desc(potEntry.createdAt)),
    conn
      .select()
      .from(period)
      .where(eq(period.userId, userId))
      .orderBy(desc(period.startDate), desc(period.createdAt)),
    conn.select().from(goal).where(eq(goal.userId, userId)).limit(1),
    conn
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
    conn
      .select({ occurredOn: transaction.occurredOn })
      .from(transaction)
      .where(and(eq(transaction.userId, userId), isNull(transaction.deletedAt)))
      .orderBy(asc(transaction.occurredOn))
      .limit(1),
    conn
      .select({
        occurredOn: transaction.occurredOn,
        createdAt: transaction.createdAt,
      })
      .from(transaction)
      .where(and(eq(transaction.userId, userId), isNull(transaction.deletedAt)))
      .orderBy(desc(transaction.occurredOn), desc(transaction.createdAt))
      .limit(1),
  ]);

  const { items: recurringItems, subscriptionBurn } = await listRecurringItems(
    userId,
    homeCurrency,
    {
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
      preloadedAccounts: accountsResult.accounts,
      conn,
      cacheOnlyRates: true,
    },
  );

  // Collect all cached daily rates needed for pure domain assembly + usual daily spend.
  const foreignCurrencies = new Set<string>();
  const directPairs = new Map<string, { base: string; quote: string }>();
  const accountById = new Map(accountsResult.accounts.map((a) => [a.id, a]));

  for (const acc of accountsResult.accounts) {
    if (acc.currency !== homeCurrency) foreignCurrencies.add(acc.currency);
  }
  for (const item of recurringItems) {
    if (item.currency !== homeCurrency) foreignCurrencies.add(item.currency);
    const linked = item.defaultAccountId
      ? (accountById.get(item.defaultAccountId) ?? null)
      : null;
    if (
      linked &&
      linked.currency !== item.currency &&
      linked.currency !== homeCurrency &&
      item.currency !== homeCurrency
    ) {
      directPairs.set(`${item.currency}->${linked.currency}`, {
        base: item.currency,
        quote: linked.currency,
      });
    }
  }
  for (const tx of recentSpendTxs) {
    if (tx.currency !== homeCurrency) foreignCurrencies.add(tx.currency);
  }

  const [ratesToHomeMap, directPairResults] = await Promise.all([
    getRatesToHome(homeCurrency, Array.from(foreignCurrencies), {
      conn,
      cacheOnly: true,
    }),
    Promise.all(
      Array.from(directPairs.values()).map((pair) =>
        getDailyRate(pair.base, pair.quote, { conn, cacheOnly: true }),
      ),
    ),
  ]);

  const dailyQuotes: RateQuote[] = [];
  for (const r of ratesToHomeMap.values()) {
    dailyQuotes.push({ base: r.base, quote: r.quote, rate: r.rate });
  }
  for (const info of directPairResults) {
    if (info) {
      dailyQuotes.push({ base: info.base, quote: info.quote, rate: info.rate });
    }
  }

  // N10: Pure domain assembly of Safe-to-Spend inputs.
  const planAccountInputs: PlanAccountInput[] = accountsResult.accounts.map(
    (a) => ({
      id: a.id,
      type: a.type,
      currency: a.currency,
      archived: a.archived,
      includeInSpendable: a.includeInSpendable,
      balanceMinor: a.balanceMinor,
      customRateToHome: a.customRateToHome,
    }),
  );

  const planRecurringInputs: PlanRecurringInput[] = recurringItems.map((r) => ({
    id: r.id,
    kind: r.kind,
    active: r.active,
    startsPeriod: r.startsPeriod,
    currency: r.currency,
    expectedAmountMinor: r.expectedAmountMinor,
    intervalUnit: r.intervalUnit,
    intervalCount: r.intervalCount,
    anchorDay: r.anchorDay,
    nextDueDate: r.nextDueDate,
    lastPaidDate: r.lastPaidDate,
    createdOn: toLocalIsoDateInTimeZone(r.createdAt, settings.timezone),
    defaultAccountId: r.defaultAccountId,
  }));

  const assembled = assembleSafeToSpendInputs({
    homeCurrency,
    todayIso,
    accounts: planAccountInputs,
    recurringItems: planRecurringInputs,
    dailyRates: dailyQuotes,
    nextSalaryDateOverride: options?.nextSalaryDateOverride,
  });

  const salaryItem = assembled.salaryItemId
    ? (recurringItems.find((r) => r.id === assembled.salaryItemId) ?? null)
    : null;

  const goalRow = goalRows[0] ?? null;
  const {
    potBalanceMinor,
    investedTotalMinor,
    averageMonthlyPotGrowthMinor,
    goalProjection,
  } = computePotAndGoalMetrics({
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
    spendableCashMinor: assembled.spendableCashMinor,
    potBalanceMinor,
    billsReservedMinor: assembled.billsReservedMinor,
    creditOwedMinor: assembled.creditOwedMinor,
    setAsidesMinor: assembled.setAsidesMinor,
    todayIso,
    nextSalaryDate: assembled.nextSalaryDate,
  });

  // N7 + N2: Compute usual daily spend using ALL accounts (including archived),
  // never counting unpriced transactions as zero.
  const dailySpendSamples: {
    occurredOn: string;
    spendHomeMinor: number | null;
    missingRatePair?: string | null;
  }[] = [];
  for (const tx of recentSpendTxs) {
    const acc = accountById.get(tx.accountId);
    const isCredit = acc?.type === "credit";
    let spendInAccountMinor = 0;
    if (tx.type === "expense") {
      spendInAccountMinor = tx.amountMinor;
    } else if (tx.type === "adjustment") {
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
          dailyRate: ratesToHomeMap.get(tx.currency) ?? null,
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
    dailySpendSamples.push({
      occurredOn: tx.occurredOn,
      spendHomeMinor,
      missingRatePair:
        spendHomeMinor === null ? `${tx.currency}->${homeCurrency}` : null,
    });
  }

  const usualDailySpendResult = computeUsualDailySpendDetailed({
    samples: dailySpendSamples,
    earliestHistoryDate: earliestTxRows[0]?.occurredOn ?? null,
    todayIso,
  });
  const usualDailySpendMinor = usualDailySpendResult.usualDailySpendMinor;

  const lateSalary = computeLateSalaryState({
    nextSalaryDate: assembled.nextSalaryDate,
    todayIso,
    safeToSpendMinor: safeResult.safeToSpendMinor,
    usualDailySpendMinor,
  });

  const overspendGoalDays = computeOverspendGoalDays(
    safeResult.safeToSpendMinor,
    averageMonthlyPotGrowthMinor,
  );

  const activeAccounts = accountsResult.accounts.filter((a) => !a.archived);

  // Catch-up nudge: offered when user has active accounts and no entry or catch-up for 3+ days.
  let daysSinceLastActivity: number | null = null;
  let needsCatchUp = false;
  if (activeAccounts.length > 0) {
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
      daysSinceLastActivity = Math.max(
        0,
        diffCalendarDays(latestDate, todayIso),
      );
      needsCatchUp = daysSinceLastActivity >= 3;
    } else {
      const oldestAcc = activeAccounts[0];
      if (oldestAcc) {
        const createdIso = toLocalIsoDateInTimeZone(
          oldestAcc.createdAt,
          settings.timezone,
        );
        daysSinceLastActivity = Math.max(
          0,
          diffCalendarDays(createdIso, todayIso),
        );
        needsCatchUp = daysSinceLastActivity >= 3;
      }
    }
  }

  const currentPeriodRaw = periodRows[0] ?? null;
  const currentPeriod = currentPeriodRaw
    ? await hydratePeriodLiveSalaryTx(
        conn,
        userId,
        currentPeriodRaw,
        homeCurrency,
        dailyQuotes,
      )
    : null;

  let upcomingItems: UpcomingItem[] = [];
  if (options?.includeUpcoming) {
    const upcomingRes = await listUpcoming(userId, homeCurrency, {
      days: 30,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
      preloadedAccounts: activeAccounts,
      preloadedRecurring: recurringItems,
      conn,
      cacheOnlyRates: true,
    });
    upcomingItems = upcomingRes.items;
  }

  const summary: PlanSummary = {
    homeCurrency,
    todayIso,
    minimumMonthlySavingMinor: settings.minimumMonthlySavingMinor,
    lastCatchUpAt: settings.lastCatchUpAt?.toISOString() ?? null,
    needsCatchUp,
    daysSinceLastActivity,
    safeToSpendMinor: safeResult.safeToSpendMinor,
    perDayMinor: safeResult.perDayMinor,
    daysUntilSalary: safeResult.daysUntilSalary,
    incomplete: assembled.incomplete,
    missingRatePairs: assembled.missingRatePairs,
    breakdown: safeResult.breakdown,
    nextSalary: salaryItem
      ? {
          id: salaryItem.id,
          name: salaryItem.name,
          nextDueDate: salaryItem.nextDueDate,
          amountMinor: salaryItem.expectedAmountMinor,
          currency: salaryItem.currency,
          expectedHomeMinor: salaryItem.homeAmountMinor,
        }
      : null,
    lateSalary,
    usualDailySpendMinor,
    usualDailySpendIncomplete: usualDailySpendResult.incomplete,
    usualDailySpendMissingRatePairs: usualDailySpendResult.missingRatePairs,
    overspendGoalDays,
    pot: {
      balanceMinor: potBalanceMinor,
      investedTotalMinor,
      averageMonthlyGrowthMinor: averageMonthlyPotGrowthMinor,
      entries: potEntries,
    },
    goal: goalProjection,
    currentPeriod,
    missingRateCurrencies: assembled.missingRateCurrencies,
  };

  return {
    summary,
    accounts: accountsResult.accounts,
    recurringItems,
    subscriptionBurn,
    upcomingItems,
    rates: Array.from(ratesToHomeMap.values()),
    dailyQuotes,
  };
}

/**
 * Returns the complete Plan + Home summary inside one REPEATABLE READ read-only
 * transaction (N8).
 */
export async function getPlanSummary(userId: string): Promise<PlanSummary> {
  const settings = await getOrCreateUserSettings(userId);
  await prefetchPlanRates(userId, settings);

  return db.transaction(
    async (tx) => {
      const { summary } = await computePlanSnapshotTx(tx, userId, settings);
      return summary;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * Shared single-request loader for Home and Plan pages (N8): loads accounts,
 * recurring items, upcoming items, categories, and plan summary in ONE
 * REPEATABLE READ read-only transaction.
 */
export async function getPlanPageData(userId: string): Promise<PlanPageData> {
  const settings = await getOrCreateUserSettings(userId);
  await prefetchPlanRates(userId, settings);
  // Ensure default categories exist outside read-only tx.
  const categories = await listCategories(userId);

  return db.transaction(
    async (tx) => {
      const snapshot = await computePlanSnapshotTx(tx, userId, settings, {
        includeUpcoming: true,
      });

      const activeAccountOptions: AccountOption[] = snapshot.accounts
        .filter((a) => !a.archived)
        .map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          currency: a.currency,
          archived: a.archived,
          customRateToHome: a.customRateToHome,
          includeInSpendable: a.includeInSpendable,
        }));

      return {
        settings,
        plan: snapshot.summary,
        upcomingItems: snapshot.upcomingItems,
        recurringItems: snapshot.recurringItems,
        subscriptionBurn: snapshot.subscriptionBurn,
        accounts: snapshot.accounts,
        activeAccountOptions,
        categories,
        rates: snapshot.rates,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

const inFlightPreviewSeqByUser = new Map<string, number>();

/**
 * O8: Quick-entry preview of a proposed transaction (expense, income, or transfer).
 * - Does NO persistent work at all (no user_settings creation, no rate cache writes).
 * - Takes NO row locks (plain reads inside a single REPEATABLE READ read-only transaction).
 * - Computes before and after in ONE pass using the exact same domain safe-to-spend functions.
 * - Limited to one in-flight preview per user (a newer request supersedes the older).
 */
export async function previewTransactionImpact(
  userId: string,
  input: TransactionPreviewInput,
): Promise<
  | { ok: true; preview: TransactionPreviewResult }
  | { ok: false; status: number; code?: string; error: string }
> {
  const mySeq = (inFlightPreviewSeqByUser.get(userId) ?? 0) + 1;
  inFlightPreviewSeqByUser.set(userId, mySeq);

  try {
    return await db.transaction(
      async (tx) => {
        if (inFlightPreviewSeqByUser.get(userId) !== mySeq) {
          return {
            ok: false as const,
            status: 409,
            code: "PREVIEW_SUPERSEDED",
            error: "Superseded by a newer preview request",
          };
        }

        // Plain read of userSettings without creating a row if absent.
        const [settingsRow] = await tx
          .select()
          .from(userSettings)
          .where(eq(userSettings.userId, userId))
          .limit(1);

        const settings: UserSettingsRow = settingsRow ?? {
          userId,
          homeCurrency: "EGP",
          activeCurrencies: ["EGP", "USD", "EUR"],
          locale: "en",
          timezone: null,
          hideAmounts: false,
          minimumMonthlySavingMinor: 0,
          lastCatchUpAt: null,
          onboardingCompletedAt: null,
          dismissedRecapWeek: null,
          lastCelebratedGoalMilestone: 0,
          lastCelebratedStreakMilestone: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        const todayIso = getTodayInTimeZone(settings.timezone);
        const occurredOn = input.occurredOn ?? todayIso;

        if (!isBoundedIsoDate(occurredOn)) {
          return {
            ok: false as const,
            status: 400,
            error: "Invalid transaction date (must be within 2000-2100)",
          };
        }
        if (occurredOn > todayIso) {
          return {
            ok: false as const,
            status: 400,
            error: "Future-dated transactions are not allowed",
          };
        }
        if (input.amountMinor <= 0) {
          return {
            ok: false as const,
            status: 400,
            error: "Amount must be a positive integer",
          };
        }

        // Single read-only pass for both before and after.
        const before = await computePlanSnapshotTx(tx, userId, settings);

        if (inFlightPreviewSeqByUser.get(userId) !== mySeq) {
          return {
            ok: false as const,
            status: 409,
            code: "PREVIEW_SUPERSEDED",
            error: "Superseded by a newer preview request",
          };
        }

        const accountById = new Map(before.accounts.map((a) => [a.id, a]));
        const sourceAcc = accountById.get(input.accountId);
        if (!sourceAcc) {
          return { ok: false as const, status: 404, error: "Account not found" };
        }
        if (sourceAcc.archived) {
          return {
            ok: false as const,
            status: 400,
            code: "ACCOUNT_ARCHIVED",
            error: "Cannot post a transaction to an archived account",
          };
        }

        let destAcc: AccountWithComputed | null = null;
        let destAmountMinor = input.amountMinor;
        if (input.type === "transfer") {
          if (!input.destinationAccountId) {
            return {
              ok: false as const,
              status: 400,
              error: "Transfer requires a destination account",
            };
          }
          if (input.destinationAccountId === input.accountId) {
            return {
              ok: false as const,
              status: 400,
              error: "Transfer source and destination accounts must differ",
            };
          }
          destAcc = accountById.get(input.destinationAccountId) ?? null;
          if (!destAcc) {
            return {
              ok: false as const,
              status: 404,
              error: "Destination account not found",
            };
          }
          if (destAcc.archived) {
            return {
              ok: false as const,
              status: 400,
              code: "ACCOUNT_ARCHIVED",
              error: "Cannot transfer to an archived account",
            };
          }
          if (sourceAcc.currency !== destAcc.currency) {
            if (
              input.destinationAmountMinor === null ||
              input.destinationAmountMinor === undefined ||
              input.destinationAmountMinor <= 0
            ) {
              return {
                ok: false as const,
                status: 400,
                error:
                  "Cross-currency transfer requires destinationAmountMinor",
              };
            }
            destAmountMinor = input.destinationAmountMinor;
          }
        }

        // Compute simulated post-entry account balances in memory.
        const amtBig = BigInt(input.amountMinor);
        const destAmtBig = BigInt(destAmountMinor);
        const afterAccounts: PlanAccountInput[] = [];

        try {
          for (const acc of before.accounts) {
            let balBig = BigInt(acc.balanceMinor);
            if (acc.id === sourceAcc.id) {
              if (acc.type === "credit") {
                if (input.type === "expense" || input.type === "transfer") {
                  balBig += amtBig;
                } else if (input.type === "income") {
                  balBig -= amtBig;
                }
              } else {
                if (input.type === "expense" || input.type === "transfer") {
                  balBig -= amtBig;
                } else if (input.type === "income") {
                  balBig += amtBig;
                }
              }
            }
            if (destAcc && acc.id === destAcc.id && input.type === "transfer") {
              balBig += acc.type === "credit" ? -destAmtBig : destAmtBig;
            }

            const nextBalanceMinor = toSafeInteger(balBig, "Account balance");
            if (
              (acc.id === sourceAcc.id || acc.id === destAcc?.id) &&
              acc.currency !== settings.homeCurrency &&
              acc.customRateToHome
            ) {
              convertMinorUnits(
                nextBalanceMinor,
                acc.currency,
                settings.homeCurrency,
                acc.customRateToHome,
              );
            }

            afterAccounts.push({
              id: acc.id,
              type: acc.type,
              currency: acc.currency,
              archived: acc.archived,
              includeInSpendable: acc.includeInSpendable,
              balanceMinor: nextBalanceMinor,
              customRateToHome: acc.customRateToHome,
            });
          }
        } catch {
          return {
            ok: false as const,
            status: 400,
            code: "BALANCE_OVERFLOW",
            error:
              "Transaction would push an account balance beyond safe integer bounds",
          };
        }

        const planRecurringInputs: PlanRecurringInput[] =
          before.recurringItems.map((r) => ({
            id: r.id,
            kind: r.kind,
            active: r.active,
            startsPeriod: r.startsPeriod,
            currency: r.currency,
            expectedAmountMinor: r.expectedAmountMinor,
            intervalUnit: r.intervalUnit,
            intervalCount: r.intervalCount,
            anchorDay: r.anchorDay,
            nextDueDate: r.nextDueDate,
            lastPaidDate: r.lastPaidDate,
            createdOn: toLocalIsoDateInTimeZone(r.createdAt, settings.timezone),
            defaultAccountId: r.defaultAccountId,
          }));

        const assembledAfter = assembleSafeToSpendInputs({
          homeCurrency: settings.homeCurrency,
          todayIso,
          accounts: afterAccounts,
          recurringItems: planRecurringInputs,
          dailyRates: before.dailyQuotes,
        });

        const safeAfter = computeSafeToSpend({
          spendableCashMinor: assembledAfter.spendableCashMinor,
          potBalanceMinor: before.summary.pot.balanceMinor,
          billsReservedMinor: assembledAfter.billsReservedMinor,
          creditOwedMinor: assembledAfter.creditOwedMinor,
          setAsidesMinor: assembledAfter.setAsidesMinor,
          todayIso,
          nextSalaryDate: assembledAfter.nextSalaryDate,
        });

        return {
          ok: true as const,
          preview: {
            currentSafeToSpendMinor: before.summary.safeToSpendMinor,
            safeToSpendAfterMinor: safeAfter.safeToSpendMinor,
            incomplete: assembledAfter.incomplete,
            missingRatePairs: assembledAfter.missingRatePairs,
          },
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  } finally {
    if (inFlightPreviewSeqByUser.get(userId) === mySeq) {
      inFlightPreviewSeqByUser.delete(userId);
    }
  }
}

/**
 * Executes payday sweep + floor + new period creation inside the same DB
 * transaction as confirming the salary recurring item (I2, I6, N2, N4, N9):
 * 1. Rejects if `occurredOn` is before the current period's startDate (409).
 * 2. Computes pre-salary plan summary using ONLY `tx` and cached rates.
 * 3. Computes sweep + floor (skips sweep if incomplete rates, caps sweep at MAX_AMOUNT_MINOR).
 * 4. Inserts salary tx + advances recurring item.
 * 5. Inserts period + pot entries (`sweep`, `floor`).
 * 6. Computes post-salary plan summary with the EXACT same function Home uses,
 *    persists the snapshot on `period`, and returns it.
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
    salaryAccountIncludeInSpendable,
    salaryAmountAccountMinor,
    occurredOn,
    insertSalaryTxAndAdvance,
  } = params;

  // N9: A new period may not start before the current period's start date.
  const [latestPeriod] = await tx
    .select({ id: period.id, startDate: period.startDate })
    .from(period)
    .where(eq(period.userId, userId))
    .orderBy(desc(period.startDate), desc(period.createdAt))
    .limit(1);

  if (latestPeriod && occurredOn < latestPeriod.startDate) {
    return {
      ok: false as const,
      status: 409,
      code: "PERIOD_START_BEFORE_CURRENT",
      error: "A new period cannot start before the current period's start date",
    };
  }

  // N5: At most one period may start on a given local date.
  if (latestPeriod && occurredOn === latestPeriod.startDate) {
    return {
      ok: false as const,
      status: 409,
      code: "PERIOD_START_DATE_CONFLICT",
      error: "A period already starts on this date",
    };
  }

  const [settingsRow] = await tx
    .select()
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);

  const effectiveSettings: UserSettingsRow = settingsRow ?? {
    userId,
    homeCurrency,
    activeCurrencies: [...activeCurrencies],
    locale: "en",
    timezone: timeZone,
    hideAmounts: false,
    minimumMonthlySavingMinor,
    lastCatchUpAt: null,
    onboardingCompletedAt: null,
    dismissedRecapWeek: null,
    lastCelebratedGoalMilestone: 0,
    lastCelebratedStreakMilestone: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // Pre-salary plan summary using the exact same function Home uses (on `tx`, cache-only rates).
  const preSnapshot = await computePlanSnapshotTx(tx, userId, effectiveSettings);
  const sweepSkippedIncomplete = preSnapshot.summary.incomplete;

  const { sweepMinor, floorMinor, newPotBalanceMinor } =
    computePaydaySweepAndFloor({
      isFirstPeriod: !latestPeriod,
      preSalarySafeToSpendMinor: preSnapshot.summary.safeToSpendMinor,
      currentPotBalanceMinor: preSnapshot.summary.pot.balanceMinor,
      minimumMonthlySavingMinor,
      skipSweep: sweepSkippedIncomplete,
    });

  if (newPotBalanceMinor < 0) {
    return {
      ok: false as const,
      status: 409,
      code: "INSUFFICIENT_POT_BALANCE",
      error: "Savings pot balance cannot go below zero",
    };
  }

  // Insert salary transaction & advance recurring item nextDueDate.
  const updatedItem = await insertSalaryTxAndAdvance();

  // Create period row (snapshot fields populated after post-salary summary).
  const [createdPeriod] = await tx
    .insert(period)
    .values({
      userId,
      startDate: occurredOn,
      salaryTransactionId,
      salaryAmountHomeMinor: 0,
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      savingMinor: floorMinor,
      sweptMinor: sweepMinor,
      safeToSpendAfterMinor: 0,
      sweepSkippedIncomplete,
      missingRatePairs: [],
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

  // N2: After all payday writes, compute the plan summary inside the SAME transaction
  // with the SAME function Home uses.
  const postSnapshot = await computePlanSnapshotTx(
    tx,
    userId,
    effectiveSettings,
  );

  // Salary in home currency actually added to spendable cash (0 if receiving account is not spendable).
  // When both pre and post snapshots are complete, use exact delta (after - before) so FX
  // rounding never makes the receipt lines differ from the stored total by a minor unit.
  // N4: Never substitute a raw foreign amount if the rate is missing.
  let salaryAmountHomeMinor = 0;
  const snapshotMissingPairs = new Set(postSnapshot.summary.missingRatePairs);
  const safeToSpendAfterIncomplete = postSnapshot.summary.incomplete;
  if (!preSnapshot.summary.incomplete && !safeToSpendAfterIncomplete) {
    salaryAmountHomeMinor = computePaydaySalaryContributionMinor({
      preSpendableCashMinor: preSnapshot.summary.breakdown.spendableCashMinor,
      postSpendableCashMinor: postSnapshot.summary.breakdown.spendableCashMinor,
    });
  } else if (salaryAccountIncludeInSpendable) {
    if (salaryAccountCurrency === homeCurrency) {
      salaryAmountHomeMinor = salaryAmountAccountMinor;
    } else {
      const salaryRate = resolveCurrencyPairRate({
        fromCurrency: salaryAccountCurrency,
        toCurrency: homeCurrency,
        homeCurrency,
        fromAccount: {
          currency: salaryAccountCurrency,
          customRateToHome: salaryAccountCustomRate,
        },
        dailyRates: postSnapshot.dailyQuotes,
      });
      if (salaryRate) {
        salaryAmountHomeMinor = convertMinorUnitsRational(
          salaryAmountAccountMinor,
          salaryAccountCurrency,
          homeCurrency,
          salaryRate.rate,
        );
      } else {
        snapshotMissingPairs.add(`${salaryAccountCurrency}->${homeCurrency}`);
      }
    }
  }

  const finalMissingPairs = Array.from(snapshotMissingPairs).sort();
  const spendableBeforeMinor =
    preSnapshot.summary.incomplete || safeToSpendAfterIncomplete
      ? null
      : computePaydaySpendableBeforeMinor({
          preSpendableCashMinor:
            preSnapshot.summary.breakdown.spendableCashMinor,
          prePotBalanceMinor: preSnapshot.summary.breakdown.potBalanceMinor,
          sweepMinor,
        });

  const [finalPeriod] = await tx
    .update(period)
    .set({
      spendableBeforeMinor,
      salaryAmountHomeMinor,
      billsReservedMinor: postSnapshot.summary.breakdown.billsReservedMinor,
      creditOwedMinor: postSnapshot.summary.breakdown.creditOwedMinor,
      setAsidesMinor: postSnapshot.summary.breakdown.setAsidesMinor,
      savingMinor: floorMinor,
      sweptMinor: sweepMinor,
      safeToSpendAfterMinor: postSnapshot.summary.safeToSpendMinor,
      safeToSpendAfterIncomplete,
      sweepSkippedIncomplete,
      missingRatePairs: finalMissingPairs,
    })
    .where(and(eq(period.userId, userId), eq(period.id, createdPeriod.id)))
    .returning();

  const originalSalary =
    salaryAccountCurrency !== homeCurrency
      ? {
          amountMinor: salaryAmountAccountMinor,
          currency: salaryAccountCurrency,
        }
      : null;

  return {
    ok: true as const,
    snapshot: buildSnapshotFromPeriod(finalPeriod, originalSalary),
    updatedItem,
  };
};

/**
 * N4: Returns the immutable payday confirmation snapshot stored at confirmation
 * time, looked up by `salaryTransactionId` without overwriting from live edits.
 */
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

  return buildSnapshotFromPeriod(p);
}

export async function getPeriodById(
  userId: string,
  periodId: string,
): Promise<PeriodRow | null> {
  const [row, settings] = await Promise.all([
    db
      .select()
      .from(period)
      .where(and(eq(period.userId, userId), eq(period.id, periodId)))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    getOrCreateUserSettings(userId),
  ]);
  if (!row) return null;

  const ratesMap = await getRatesToHome(
    settings.homeCurrency,
    settings.activeCurrencies,
    { cacheOnly: true },
  );
  const dailyQuotes: RateQuote[] = Array.from(ratesMap.values()).map((r) => ({
    base: r.base,
    quote: r.quote,
    rate: r.rate,
  }));

  return hydratePeriodLiveSalaryTx(
    db,
    userId,
    row,
    settings.homeCurrency,
    dailyQuotes,
  );
}

export async function updatePeriodSaving(
  userId: string,
  periodId: string,
  savingMinor: number,
): Promise<
  | { ok: true; period: PeriodRow; paydayPlan: PaydayPlanSnapshot }
  | { ok: false; status: number; code?: string; error: string }
> {
  return db.transaction(async (tx) => {
    // I2: Every pot writer takes the user-settings row lock and validates pot balance >= 0.
    await lockUserSettingsTx(tx, userId);

    const [existing] = await tx
      .select()
      .from(period)
      .where(and(eq(period.userId, userId), eq(period.id, periodId)))
      .for("update");

    if (!existing) {
      return { ok: false as const, status: 404, error: "Period not found" };
    }

    const potRows = await tx
      .select({
        id: potEntry.id,
        kind: potEntry.kind,
        periodId: potEntry.periodId,
        amountMinor: potEntry.amountMinor,
      })
      .from(potEntry)
      .where(eq(potEntry.userId, userId));

    const floorEntry = potRows.find(
      (r) => r.periodId === periodId && r.kind === "floor",
    );
    let currentSum = BigInt(0);
    for (const r of potRows) currentSum += BigInt(r.amountMinor);
    const oldFloor = floorEntry ? BigInt(floorEntry.amountMinor) : BigInt(0);
    const nextPotSum = currentSum - oldFloor + BigInt(savingMinor);

    if (nextPotSum < BigInt(0)) {
      return {
        ok: false as const,
        status: 409,
        code: "INSUFFICIENT_POT_BALANCE",
        error:
          "Cannot reduce saving below what has already been withdrawn or invested from the pot",
      };
    }

    const nextSafeToSpendAfterMinor = toSafeInteger(
      BigInt(existing.safeToSpendAfterMinor) +
        BigInt(existing.savingMinor) -
        BigInt(savingMinor),
      "Safe to spend after",
    );

    const [updated] = await tx
      .update(period)
      .set({
        savingMinor,
        safeToSpendAfterMinor: nextSafeToSpendAfterMinor,
      })
      .where(and(eq(period.userId, userId), eq(period.id, periodId)))
      .returning();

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

    return {
      ok: true as const,
      period: updated,
      paydayPlan: buildSnapshotFromPeriod(updated),
    };
  });
}

export async function listPotEntries(userId: string): Promise<{
  balanceMinor: number;
  investedTotalMinor: number;
  entries: PotEntryRow[];
}> {
  const entries = await db
    .select()
    .from(potEntry)
    .where(eq(potEntry.userId, userId))
    .orderBy(desc(potEntry.occurredOn), desc(potEntry.createdAt));

  let sum = BigInt(0);
  let invested = BigInt(0);
  for (const e of entries) {
    sum += BigInt(e.amountMinor);
    if (e.kind === "invest") {
      invested += -BigInt(e.amountMinor);
    }
  }
  return {
    balanceMinor: toSafeInteger(sum, "Pot balance"),
    investedTotalMinor: toSafeInteger(invested, "Invested total"),
    entries,
  };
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
    kind: "manual" | "withdraw" | "invest";
    amountMinor: number;
    occurredOn?: string;
    note?: string | null;
  },
): Promise<
  | {
      ok: true;
      entry: PotEntryRow;
      balanceMinor: number;
      investedTotalMinor: number;
    }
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
      .select({ kind: potEntry.kind, amountMinor: potEntry.amountMinor })
      .from(potEntry)
      .where(eq(potEntry.userId, userId));
    let currentSum = BigInt(0);
    let currentInvested = BigInt(0);
    for (const r of existingRows) {
      currentSum += BigInt(r.amountMinor);
      if (r.kind === "invest") {
        currentInvested += -BigInt(r.amountMinor);
      }
    }

    const signedAmount =
      input.kind === "withdraw" || input.kind === "invest"
        ? -input.amountMinor
        : input.amountMinor;
    const nextSum = currentSum + BigInt(signedAmount);

    // I2: Pot balance can never go below zero (409).
    if (nextSum < BigInt(0)) {
      return {
        ok: false as const,
        status: 409,
        code: "INSUFFICIENT_POT_BALANCE",
        error:
          input.kind === "invest"
            ? "Invested amount exceeds current savings pot balance"
            : "Withdrawal exceeds current savings pot balance",
      };
    }

    const nextInvested =
      input.kind === "invest"
        ? currentInvested + BigInt(input.amountMinor)
        : currentInvested;

    const balanceMinor = toSafeInteger(nextSum, "Pot balance");
    const investedTotalMinor = toSafeInteger(nextInvested, "Invested total");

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

    return {
      ok: true as const,
      entry: created,
      balanceMinor,
      investedTotalMinor,
    };
  });
}

export async function deletePotEntry(
  userId: string,
  entryId: string,
): Promise<
  | { ok: true; balanceMinor: number }
  | { ok: false; status: number; code?: string; error: string }
> {
  return db.transaction(async (tx) => {
    // I2: Take user-settings lock, forbid deleting automatic entries, validate pot >= 0.
    await lockUserSettingsTx(tx, userId);

    const [target] = await tx
      .select()
      .from(potEntry)
      .where(and(eq(potEntry.userId, userId), eq(potEntry.id, entryId)))
      .for("update");

    if (!target) {
      return {
        ok: false as const,
        status: 404,
        code: "NOT_FOUND",
        error: "Pot entry not found",
      };
    }

    if (target.kind === "floor" || target.kind === "sweep") {
      return {
        ok: false as const,
        status: 409,
        code: "AUTOMATIC_POT_ENTRY",
        error: "Automatic pot entries can only be changed through their period",
      };
    }

    const allRows = await tx
      .select({ amountMinor: potEntry.amountMinor })
      .from(potEntry)
      .where(eq(potEntry.userId, userId));

    let currentSum = BigInt(0);
    for (const r of allRows) currentSum += BigInt(r.amountMinor);
    const nextSum = currentSum - BigInt(target.amountMinor);

    if (nextSum < BigInt(0)) {
      return {
        ok: false as const,
        status: 409,
        code: "INSUFFICIENT_POT_BALANCE",
        error: "Deleting this entry would make the savings pot balance negative",
      };
    }

    await tx
      .delete(potEntry)
      .where(and(eq(potEntry.userId, userId), eq(potEntry.id, entryId)));

    return {
      ok: true as const,
      balanceMinor: toSafeInteger(nextSum, "Pot balance"),
    };
  });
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
    expectedCalculatedBalanceMinor: number;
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
        return {
          ok: false as const,
          status: 400,
          error: "Invalid catch-up date",
        };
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

      // I5: Account ids in the balance list must be unique.
      const accountIdSet = new Set<string>();
      for (const entry of input.accounts) {
        if (accountIdSet.has(entry.accountId)) {
          return {
            ok: false as const,
            status: 400,
            code: "DUPLICATE_ACCOUNT",
            error: "Duplicate account in catch-up balance list",
          };
        }
        accountIdSet.add(entry.accountId);
      }

      const namedSpends = input.namedSpends ?? [];

      // I5: Every named spend must belong to an account in the balance list.
      for (const spend of namedSpends) {
        if (!accountIdSet.has(spend.accountId)) {
          return {
            ok: false as const,
            status: 400,
            code: "SPEND_ACCOUNT_NOT_IN_LIST",
            error: "Named spend must belong to an account in the balance list",
          };
        }
      }

      const uniqueAccountIds = Array.from(accountIdSet);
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

      // I4: Catch-up rows must reference active accounts.
      for (const acc of lockedAccounts) {
        if (acc.archived) {
          return {
            ok: false as const,
            status: 400,
            code: "ACCOUNT_ARCHIVED",
            error: "Cannot run catch-up on an archived account",
          };
        }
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
            return {
              ok: false as const,
              status: 404,
              error: "Category not found",
            };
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
          expectedCalculatedBalanceMinor: entry.expectedCalculatedBalanceMinor,
        };
      });

      // I5: Under the lock, reject with 409 if any current calculated balance differs from what the client was shown.
      for (const item of catchUpInputs) {
        if (
          item.calculatedBalanceMinor !== item.expectedCalculatedBalanceMinor
        ) {
          return {
            ok: false as const,
            status: 409,
            code: "STALE_BALANCES",
            error: "Balances changed since you opened catch-up. Please review.",
          };
        }
      }

      const mappedSpends = namedSpends.map((s) => ({
        accountId: s.accountId,
        amountMinor: s.amountMinor,
        categoryId: s.categoryId ?? null,
        note: s.note ?? null,
      }));

      // I5: Named spends may not exceed that account's spending gap.
      const spendValidation = validateCatchUpNamedSpends(
        catchUpInputs,
        mappedSpends,
      );
      if (!spendValidation.ok) {
        return {
          ok: false as const,
          status: 400,
          code: spendValidation.code,
          error:
            spendValidation.code === "NAMED_SPEND_EXCEEDS_GAP"
              ? "Named spends cannot exceed the account's spending gap"
              : "Named spend must belong to an account in the balance list",
        };
      }

      const adjustments = computeCatchUpAdjustments(catchUpInputs, mappedSpends);

      // I5: Generated adjustments must respect the single-amount limit.
      for (const adj of adjustments) {
        if (Math.abs(adj.adjustmentAmountMinor) > MAX_AMOUNT_MINOR) {
          return {
            ok: false as const,
            status: 400,
            code: "AMOUNT_LIMIT_EXCEEDED",
            error: "Generated adjustment exceeds the single-amount limit",
          };
        }
      }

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
    // I3: Under the settings lock, reject (409) if onboardingCompletedAt is set or any account already exists.
    const settings = await lockUserSettingsTx(tx, userId);

    if (settings.onboardingCompletedAt !== null) {
      return {
        ok: false as const,
        status: 409,
        code: "ONBOARDING_ALREADY_COMPLETED",
        error: "Onboarding has already been completed",
      };
    }

    const [existingAccount] = await tx
      .select({ id: financialAccount.id })
      .from(financialAccount)
      .where(eq(financialAccount.userId, userId))
      .limit(1);

    if (existingAccount) {
      return {
        ok: false as const,
        status: 409,
        code: "ONBOARDING_ALREADY_COMPLETED",
        error: "Onboarding has already been completed",
      };
    }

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

    // I3: Compute first due date with bounded schedule helper (no dates past 2100).
    const todayIso = getTodayInTimeZone(settings.timezone);
    let nextDueDate: string;
    try {
      nextDueDate = computeFirstDueDateForDay(todayIso, input.salary.usualDay);
    } catch {
      return {
        ok: false as const,
        status: 400,
        code: "DATE_OUT_OF_RANGE",
        error: "Next due date would exceed supported date range (2000-2100)",
      };
    }

    const createdAccounts: FinancialAccountRow[] = [];
    for (let i = 0; i < input.accounts.length; i++) {
      const acc = input.accounts[i];
      const isCredit = acc.type === "credit";
      const billingMode = isCredit
        ? (acc.creditBillingMode ?? "statement")
        : null;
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
        onboardingCompletedAt: new Date(),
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
