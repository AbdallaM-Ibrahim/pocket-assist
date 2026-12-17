import { and, asc, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import {
  addCalendarDays,
  getIsoWeekBounds,
  getLocalDateTimeInTimeZone,
  getTodayInTimeZone,
  toLocalIsoDateInTimeZone,
} from "@/domain/dates";
import {
  convertMinorUnits,
  resolveEffectiveRate,
  type RateQuote,
} from "@/domain/exchange";
import {
  computeCategorySpending,
  computeNetWorthHistory,
  computeSavingsRateByPeriod,
  computeStreak,
  computeWeeklyRecap,
  GOAL_MILESTONES,
  selectPendingGoalMilestone,
  selectPendingMilestone,
  STREAK_MILESTONES,
  type CategorySpendingSummary,
  type InsightsAccountSnapshot,
  type InsightsPotEntryInput,
  type InsightsTransactionInput,
  type NetWorthHistory,
  type PeriodSavingsRateRow,
  type StreakSummary,
  type WeeklyRecapSummary,
} from "@/domain/insights";
import { shouldShowEveningCheckInPrompt } from "@/domain/notifications";
import { computePotAndGoalMetrics, type GoalProjection } from "@/domain/plan";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountsWithBalances,
} from "./accounts";
import { listCategories } from "./categories";
import { db } from "./db";
import {
  catchUp,
  dailyCheckIn,
  financialAccount,
  goal,
  period,
  potEntry,
  transaction,
} from "./db/schema";
import { getRatesToHome } from "./rates";
import { getOrCreateUserSettings } from "./users";

export interface CelebrationsState {
  pendingGoalMilestone: (typeof GOAL_MILESTONES)[number] | null;
  pendingStreakMilestone: (typeof STREAK_MILESTONES)[number] | null;
  lastCelebratedGoalMilestone: number;
  lastCelebratedStreakMilestone: number;
}

export interface InsightsData {
  homeCurrency: string;
  todayIso: string;
  categorySpending: CategorySpendingSummary;
  savingsRate: PeriodSavingsRateRow[];
  netWorth: NetWorthHistory;
  goal: {
    projection: GoalProjection;
    averageMonthlyPotGrowthMinor: number;
  } | null;
  weeklyRecap: WeeklyRecapSummary;
  streak: StreakSummary;
  celebrations: CelebrationsState;
}

export interface HomeCheckInState {
  todayIso: string;
  hasTransactionToday: boolean;
  hasCheckInToday: boolean;
  showEveningPrompt: boolean;
}

export interface HomeRetentionData {
  weeklyRecap: WeeklyRecapSummary;
  streak: StreakSummary;
  celebrations: CelebrationsState;
  checkIn: HomeCheckInState;
}

export async function getInsightsData(userId: string): Promise<InsightsData> {
  const settings = await getOrCreateUserSettings(userId);
  const homeCurrency = settings.homeCurrency;
  const todayIso = getTodayInTimeZone(settings.timezone);

  const currenciesNeeded = await getUserCurrenciesNeedingDailyRates(
    userId,
    homeCurrency,
    settings.activeCurrencies,
  );
  if (currenciesNeeded.length > 0) {
    await getRatesToHome(homeCurrency, currenciesNeeded);
  }
  const categories = await listCategories(userId);

  return db.transaction(
    async (tx) => {
      const [
        accountsResult,
        txRows,
        catchUpRows,
        checkInRows,
        periodRows,
        potRows,
        goalRows,
      ] = await Promise.all([
        listAccountsWithBalances(userId, homeCurrency, {
          includeArchived: true,
          timeZone: settings.timezone,
          activeCurrencies: settings.activeCurrencies,
          conn: tx,
          cacheOnlyRates: true,
        }),
        tx
          .select({
            id: transaction.id,
            accountId: transaction.accountId,
            type: transaction.type,
            amountMinor: transaction.amountMinor,
            currency: transaction.currency,
            categoryId: transaction.categoryId,
            occurredOn: transaction.occurredOn,
            destinationAccountId: transaction.destinationAccountId,
            destinationAmountMinor: transaction.destinationAmountMinor,
          })
          .from(transaction)
          .where(
            and(eq(transaction.userId, userId), isNull(transaction.deletedAt)),
          )
          .orderBy(asc(transaction.occurredOn), asc(transaction.createdAt)),
        tx
          .select({ occurredOn: catchUp.occurredOn })
          .from(catchUp)
          .where(eq(catchUp.userId, userId)),
        tx
          .select({ occurredOn: dailyCheckIn.occurredOn })
          .from(dailyCheckIn)
          .where(eq(dailyCheckIn.userId, userId)),
        tx
          .select({
            id: period.id,
            startDate: period.startDate,
          })
          .from(period)
          .where(eq(period.userId, userId))
          .orderBy(asc(period.startDate), asc(period.createdAt)),
        tx
          .select({
            id: potEntry.id,
            kind: potEntry.kind,
            amountMinor: potEntry.amountMinor,
            occurredOn: potEntry.occurredOn,
            periodId: potEntry.periodId,
          })
          .from(potEntry)
          .where(eq(potEntry.userId, userId))
          .orderBy(desc(potEntry.occurredOn), desc(potEntry.createdAt)),
        tx.select().from(goal).where(eq(goal.userId, userId)).limit(1),
      ]);

      const foreignCurrencies = new Set<string>();
      for (const acc of accountsResult.accounts) {
        if (acc.currency !== homeCurrency) foreignCurrencies.add(acc.currency);
      }
      for (const row of txRows) {
        if (row.currency !== homeCurrency) foreignCurrencies.add(row.currency);
      }

      const ratesMap = await getRatesToHome(
        homeCurrency,
        Array.from(foreignCurrencies),
        { conn: tx, cacheOnly: true },
      );

      const dailyQuotes: RateQuote[] = Array.from(ratesMap.values()).map(
        (r) => ({
          base: r.base,
          quote: r.quote,
          rate: r.rate,
        }),
      );

      const accountById = new Map(
        accountsResult.accounts.map((a) => [a.id, a]),
      );
      const categoryById = new Map(categories.map((c) => [c.id, c]));
      const untrackedCategory =
        categories.find((c) => c.isSystem && c.kind === "expense") ?? null;

      const domainTxs: InsightsTransactionInput[] = txRows.map((row) => {
        const acc = accountById.get(row.accountId);
        const cat = row.categoryId
          ? (categoryById.get(row.categoryId) ?? null)
          : null;

        let amountHomeMinor: number | null = null;
        if (row.currency === homeCurrency) {
          amountHomeMinor = row.amountMinor;
        } else {
          const effectiveRate =
            acc?.effectiveRate ??
            resolveEffectiveRate({
              currency: row.currency,
              homeCurrency,
              customRateToHome: acc?.customRateToHome ?? null,
              dailyRate: ratesMap.get(row.currency) ?? null,
            });
          if (effectiveRate) {
            amountHomeMinor = convertMinorUnits(
              row.amountMinor,
              row.currency,
              homeCurrency,
              effectiveRate.rate,
            );
          }
        }

        return {
          id: row.id,
          accountId: row.accountId,
          accountType: acc?.type ?? "debit",
          type: row.type,
          amountMinor: row.amountMinor,
          currency: row.currency,
          amountHomeMinor,
          categoryId: row.categoryId,
          categoryName: cat?.name ?? null,
          categoryIsSystem: cat?.isSystem ?? false,
          occurredOn: row.occurredOn,
          destinationAccountId: row.destinationAccountId,
          destinationAmountMinor: row.destinationAmountMinor,
        };
      });

      const domainPotEntries: InsightsPotEntryInput[] = potRows.map((e) => ({
        id: e.id,
        kind: e.kind,
        amountMinor: e.amountMinor,
        occurredOn: e.occurredOn,
        periodId: e.periodId,
      }));

      const accountSnapshots: InsightsAccountSnapshot[] =
        accountsResult.accounts.map((a) => ({
          id: a.id,
          type: a.type,
          currency: a.currency,
          balanceMinor: a.balanceMinor,
          customRateToHome: a.customRateToHome,
          createdOn: toLocalIsoDateInTimeZone(a.createdAt, settings.timezone),
        }));

      const earliestTxDate = txRows[0]?.occurredOn ?? null;
      let earliestHistoryDate = earliestTxDate;
      for (const e of potRows) {
        if (!earliestHistoryDate || e.occurredOn < earliestHistoryDate) {
          earliestHistoryDate = e.occurredOn;
        }
      }

      const categorySpending = computeCategorySpending({
        transactions: domainTxs,
        periods: periodRows,
        todayIso,
        earliestHistoryDate,
        untrackedCategoryId: untrackedCategory?.id ?? null,
        untrackedLabel: untrackedCategory?.name ?? "Untracked",
        homeCurrency,
      });

      const savingsRate = computeSavingsRateByPeriod({
        periods: periodRows,
        transactions: domainTxs,
        potEntries: domainPotEntries,
        todayIso,
        homeCurrency,
      });

      const netWorth = computeNetWorthHistory({
        accounts: accountSnapshots,
        transactions: domainTxs,
        potEntries: domainPotEntries,
        homeCurrency,
        dailyRates: dailyQuotes,
        todayIso,
        earliestHistoryDate,
      });

      const goalRow = goalRows[0] ?? null;
      const { averageMonthlyPotGrowthMinor, goalProjection } =
        computePotAndGoalMetrics({
          entries: domainPotEntries.map((e) => ({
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

      const activityDates: string[] = [];
      for (const row of txRows) {
        activityDates.push(row.occurredOn);
      }
      for (const row of catchUpRows) {
        activityDates.push(row.occurredOn);
      }
      for (const row of checkInRows) {
        activityDates.push(row.occurredOn);
      }

      const streak = computeStreak({ activityDates, todayIso });

      let earliestActivityDate: string | null = earliestHistoryDate;
      for (const d of activityDates) {
        if (!earliestActivityDate || d < earliestActivityDate) {
          earliestActivityDate = d;
        }
      }
      for (const a of accountSnapshots) {
        if (a.createdOn && (!earliestActivityDate || a.createdOn < earliestActivityDate)) {
          earliestActivityDate = a.createdOn;
        }
      }

      const weeklyRecap = computeWeeklyRecap({
        transactions: domainTxs,
        potEntries: domainPotEntries,
        todayIso,
        dismissedRecapWeek: settings.dismissedRecapWeek,
        goalTargetMinor: goalProjection?.targetAmountMinor ?? null,
        goalProgressMinor: goalProjection?.progressMinor ?? null,
        averageMonthlyPotGrowthMinor,
        untrackedCategoryId: untrackedCategory?.id ?? null,
        homeCurrency,
        hasActivityThisWeek: streak.hasActivityThisWeek,
        earliestActivityDate,
      });

      const pendingGoalMilestone = goalProjection
        ? selectPendingGoalMilestone({
            progressMinor: goalProjection.progressMinor,
            targetAmountMinor: goalProjection.targetAmountMinor,
            lastCelebrated: settings.lastCelebratedGoalMilestone,
          })
        : null;

      const pendingStreakMilestone = selectPendingMilestone({
        value: streak.currentWeeks,
        thresholds: STREAK_MILESTONES,
        lastCelebrated: settings.lastCelebratedStreakMilestone,
      });

      return {
        homeCurrency,
        todayIso,
        categorySpending,
        savingsRate,
        netWorth,
        goal: goalProjection
          ? {
              projection: goalProjection,
              averageMonthlyPotGrowthMinor,
            }
          : null,
        weeklyRecap,
        streak,
        celebrations: {
          pendingGoalMilestone,
          pendingStreakMilestone,
          lastCelebratedGoalMilestone: settings.lastCelebratedGoalMilestone,
          lastCelebratedStreakMilestone: settings.lastCelebratedStreakMilestone,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * N12: Bounded retention query for Home (weekly recap, streak, pending milestones)
 * without computing full category spending, savings rate, or net worth history.
 */
export async function getHomeRetentionData(
  userId: string,
): Promise<HomeRetentionData> {
  const settings = await getOrCreateUserSettings(userId);
  const homeCurrency = settings.homeCurrency;
  const localNow = getLocalDateTimeInTimeZone(new Date(), settings.timezone);
  const todayIso = localNow.dateIso;
  const bounds = getIsoWeekBounds(todayIso);
  const recapFromIso = addCalendarDays(bounds.mondayIso, -7);

  const categories = await listCategories(userId);

  return db.transaction(
    async (tx) => {
      const [
        accountRows,
        recapTxRows,
        txActivityDateRows,
        catchUpDateRows,
        checkInDateRows,
        periodCountRows,
        potRows,
        goalRows,
      ] = await Promise.all([
        tx
          .select({
            id: financialAccount.id,
            type: financialAccount.type,
            currency: financialAccount.currency,
            customRateToHome: financialAccount.customRateToHome,
            createdAt: financialAccount.createdAt,
          })
          .from(financialAccount)
          .where(eq(financialAccount.userId, userId)),
        tx
          .select({
            id: transaction.id,
            accountId: transaction.accountId,
            type: transaction.type,
            amountMinor: transaction.amountMinor,
            currency: transaction.currency,
            categoryId: transaction.categoryId,
            occurredOn: transaction.occurredOn,
            destinationAccountId: transaction.destinationAccountId,
            destinationAmountMinor: transaction.destinationAmountMinor,
          })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              gte(transaction.occurredOn, recapFromIso),
              lte(transaction.occurredOn, todayIso),
            ),
          ),
        tx
          .selectDistinct({ occurredOn: transaction.occurredOn })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              lte(transaction.occurredOn, todayIso),
            ),
          ),
        tx
          .selectDistinct({ occurredOn: catchUp.occurredOn })
          .from(catchUp)
          .where(
            and(
              eq(catchUp.userId, userId),
              lte(catchUp.occurredOn, todayIso),
            ),
          ),
        tx
          .selectDistinct({ occurredOn: dailyCheckIn.occurredOn })
          .from(dailyCheckIn)
          .where(
            and(
              eq(dailyCheckIn.userId, userId),
              lte(dailyCheckIn.occurredOn, todayIso),
            ),
          ),
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(period)
          .where(eq(period.userId, userId)),
        tx
          .select({
            id: potEntry.id,
            kind: potEntry.kind,
            amountMinor: potEntry.amountMinor,
            occurredOn: potEntry.occurredOn,
            periodId: potEntry.periodId,
          })
          .from(potEntry)
          .where(eq(potEntry.userId, userId)),
        tx.select().from(goal).where(eq(goal.userId, userId)).limit(1),
      ]);

      const foreignCurrencies = new Set<string>();
      for (const row of recapTxRows) {
        if (row.currency !== homeCurrency) foreignCurrencies.add(row.currency);
      }

      const ratesMap = await getRatesToHome(
        homeCurrency,
        Array.from(foreignCurrencies),
        { conn: tx, cacheOnly: true },
      );

      const accountById = new Map(accountRows.map((a) => [a.id, a]));
      const categoryById = new Map(categories.map((c) => [c.id, c]));
      const untrackedCategory =
        categories.find((c) => c.isSystem && c.kind === "expense") ?? null;

      const domainRecapTxs: InsightsTransactionInput[] = recapTxRows.map(
        (row) => {
          const acc = accountById.get(row.accountId);
          const cat = row.categoryId
            ? (categoryById.get(row.categoryId) ?? null)
            : null;

          let amountHomeMinor: number | null = null;
          if (row.currency === homeCurrency) {
            amountHomeMinor = row.amountMinor;
          } else {
            const effectiveRate = resolveEffectiveRate({
              currency: row.currency,
              homeCurrency,
              customRateToHome: acc?.customRateToHome ?? null,
              dailyRate: ratesMap.get(row.currency) ?? null,
            });
            if (effectiveRate) {
              amountHomeMinor = convertMinorUnits(
                row.amountMinor,
                row.currency,
                homeCurrency,
                effectiveRate.rate,
              );
            }
          }

          return {
            id: row.id,
            accountId: row.accountId,
            accountType: acc?.type ?? "debit",
            type: row.type,
            amountMinor: row.amountMinor,
            currency: row.currency,
            amountHomeMinor,
            categoryId: row.categoryId,
            categoryName: cat?.name ?? null,
            categoryIsSystem: cat?.isSystem ?? false,
            occurredOn: row.occurredOn,
            destinationAccountId: row.destinationAccountId,
            destinationAmountMinor: row.destinationAmountMinor,
          };
        },
      );

      const domainPotEntries: InsightsPotEntryInput[] = potRows.map((e) => ({
        id: e.id,
        kind: e.kind,
        amountMinor: e.amountMinor,
        occurredOn: e.occurredOn,
        periodId: e.periodId,
      }));

      const goalRow = goalRows[0] ?? null;
      const periodCount = periodCountRows[0]?.count ?? 0;
      const { averageMonthlyPotGrowthMinor, goalProjection } =
        computePotAndGoalMetrics({
          entries: domainPotEntries.map((e) => ({
            kind: e.kind,
            amountMinor: e.amountMinor,
          })),
          periodCount,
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

      const activityDates: string[] = [];
      let hasTransactionToday = false;
      let hasCheckInToday = false;
      for (const r of txActivityDateRows) {
        activityDates.push(r.occurredOn);
        if (r.occurredOn === todayIso) hasTransactionToday = true;
      }
      for (const r of catchUpDateRows) activityDates.push(r.occurredOn);
      for (const r of checkInDateRows) {
        activityDates.push(r.occurredOn);
        if (r.occurredOn === todayIso) hasCheckInToday = true;
      }

      const streak = computeStreak({ activityDates, todayIso });

      // A check-in for a day is removed from consideration (not from the table)
      // if a transaction is later recorded on that day.
      const effectiveCheckInToday = hasCheckInToday && !hasTransactionToday;
      const showEveningPrompt = shouldShowEveningCheckInPrompt({
        localMinutesOfDay: localNow.minutesOfDay,
        notifyCheckInTime: settings.notifyCheckInTime,
        hasTransactionToday,
        hasCheckInToday: effectiveCheckInToday,
      });

      let earliestActivityDate: string | null = null;
      for (const d of activityDates) {
        if (!earliestActivityDate || d < earliestActivityDate) {
          earliestActivityDate = d;
        }
      }
      for (const e of domainPotEntries) {
        if (!earliestActivityDate || e.occurredOn < earliestActivityDate) {
          earliestActivityDate = e.occurredOn;
        }
      }
      for (const a of accountRows) {
        const createdOn = toLocalIsoDateInTimeZone(a.createdAt, settings.timezone);
        if (!earliestActivityDate || createdOn < earliestActivityDate) {
          earliestActivityDate = createdOn;
        }
      }

      const weeklyRecap = computeWeeklyRecap({
        transactions: domainRecapTxs,
        potEntries: domainPotEntries,
        todayIso,
        dismissedRecapWeek: settings.dismissedRecapWeek,
        goalTargetMinor: goalProjection?.targetAmountMinor ?? null,
        goalProgressMinor: goalProjection?.progressMinor ?? null,
        averageMonthlyPotGrowthMinor,
        untrackedCategoryId: untrackedCategory?.id ?? null,
        homeCurrency,
        hasActivityThisWeek: streak.hasActivityThisWeek,
        earliestActivityDate,
      });

      const pendingGoalMilestone = goalProjection
        ? selectPendingGoalMilestone({
            progressMinor: goalProjection.progressMinor,
            targetAmountMinor: goalProjection.targetAmountMinor,
            lastCelebrated: settings.lastCelebratedGoalMilestone,
          })
        : null;

      const pendingStreakMilestone = selectPendingMilestone({
        value: streak.currentWeeks,
        thresholds: STREAK_MILESTONES,
        lastCelebrated: settings.lastCelebratedStreakMilestone,
      });

      return {
        weeklyRecap,
        streak,
        celebrations: {
          pendingGoalMilestone,
          pendingStreakMilestone,
          lastCelebratedGoalMilestone: settings.lastCelebratedGoalMilestone,
          lastCelebratedStreakMilestone: settings.lastCelebratedStreakMilestone,
        },
        checkIn: {
          todayIso,
          hasTransactionToday,
          hasCheckInToday: effectiveCheckInToday,
          showEveningPrompt,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
