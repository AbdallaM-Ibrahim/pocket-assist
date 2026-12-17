import type { AccountType, TransactionType } from "./accounts";
import {
  addCalendarDays,
  diffCalendarDays,
  getIsoWeekBounds,
  getMonthEndPoints,
} from "./dates";
import {
  convertMinorUnitsRational,
  divideRoundHalfAwayFromZero,
  resolveCurrencyPairRate,
  type RateQuote,
} from "./exchange";
import { toSafeInteger } from "./money";
import type { PotEntryKind } from "./plan";

export const GOAL_MILESTONES = [25, 50, 75, 100] as const;
export const STREAK_MILESTONES = [4, 12, 26, 52] as const;

export interface PeriodInput {
  id: string;
  startDate: string;
}

export interface PeriodWindow {
  id: string | null;
  from: string;
  to: string;
  isFallback30Days: boolean;
}

export interface InsightsTransactionInput {
  id: string;
  accountId: string;
  accountType: AccountType;
  type: TransactionType;
  amountMinor: number;
  currency: string;
  /** Signed or unsigned home-currency amount for the source leg (null if rate missing). */
  amountHomeMinor: number | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryIsSystem: boolean;
  occurredOn: string;
  destinationAccountId: string | null;
  destinationAmountMinor: number | null;
}

export interface InsightsPotEntryInput {
  id: string;
  kind: PotEntryKind;
  amountMinor: number;
  occurredOn: string;
  periodId: string | null;
}

export interface InsightsAccountSnapshot {
  id: string;
  type: AccountType;
  currency: string;
  balanceMinor: number;
  customRateToHome: string | null;
}

export interface CategorySpendingRow {
  categoryId: string | null;
  categoryName: string;
  isUntracked: boolean;
  currentMinor: number;
  /** Rounded percentage 0..100 */
  sharePercent: number;
  previousAverageMinor: number | null;
  deltaMinor: number | null;
  deltaPercent: number | null;
}

export interface CategorySpendingSummary {
  window: PeriodWindow;
  previousPeriodCount: number;
  totalSpentMinor: number;
  rows: CategorySpendingRow[];
}

export interface PeriodSavingsRateRow {
  periodId: string;
  startDate: string;
  endDate: string;
  incomeMinor: number;
  spendingMinor: number;
  savedMinor: number;
  /** Rounded integer percentage of income, or null if income <= 0. */
  savingsRatePercent: number | null;
}

export interface NetWorthPoint {
  date: string;
  monthKey: string;
  netWorthMinor: number;
  assetsMinor: number;
  creditOwedMinor: number;
  investedMinor: number;
}

export interface NetWorthHistory {
  points: NetWorthPoint[];
  incomplete: boolean;
  missingRateCurrencies: string[];
}

export interface GoalWhatIfResult {
  effectiveMonthlyGrowthMinor: number;
  projectedFinishDate: string | null;
  status: "on_track" | "behind";
  /** Positive = finishes earlier by N days compared to baseline; negative = later; null = unavailable. */
  daysEarlier: number | null;
}

export interface StreakSummary {
  currentWeeks: number;
  hasActivityThisWeek: boolean;
  currentWeekKey: string;
}

export type WeeklyRecapInsight =
  | { kind: "no_activity" }
  | { kind: "untracked_high"; untrackedPercent: number }
  | {
      kind: "category_increase";
      categoryName: string;
      deltaMinor: number;
    }
  | { kind: "spending_lower"; savedDiffMinor: number }
  | { kind: "saved_this_week"; savedMinor: number }
  | { kind: "steady" };

export interface WeeklyRecapSummary {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  previousWeekStart: string;
  previousWeekEnd: string;
  spentThisWeekMinor: number;
  spentPreviousWeekMinor: number;
  spentDeltaMinor: number;
  savedThisWeekMinor: number;
  /** Positive = projected finish moved earlier by N days; negative = later; null = no goal/projection. */
  goalMovementDays: number | null;
  insight: WeeklyRecapInsight;
  /** True on Friday..Sunday when not yet dismissed for this ISO week. */
  showOnHome: boolean;
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  if (denominator <= ZERO) {
    throw new RangeError("Denominator must be positive");
  }
  if (numerator <= ZERO) {
    return ZERO;
  }
  return (numerator + denominator - ONE) / denominator;
}

/**
 * Signed spending amount in home currency for a single transaction.
 * - `expense`: positive `amountHomeMinor`
 * - `adjustment`: for credit accounts `+amountHomeMinor`, for non-credit `-amountHomeMinor`
 * - `transfer` and `income`: NEVER spending (0).
 */
export function getTransactionSpendHomeMinor(
  tx: Pick<InsightsTransactionInput, "type" | "accountType" | "amountHomeMinor">,
): number {
  if (tx.amountHomeMinor === null) return 0;
  if (tx.type === "expense") {
    return tx.amountHomeMinor;
  }
  if (tx.type === "adjustment") {
    return tx.accountType === "credit"
      ? tx.amountHomeMinor
      : -tx.amountHomeMinor;
  }
  return 0;
}

/**
 * Builds chronological period windows from sorted or unsorted periods.
 * If no periods exist, falls back to 30-day rolling windows ending at `todayIso`.
 */
export function buildPeriodWindows(params: {
  periods: readonly PeriodInput[];
  todayIso: string;
  earliestHistoryDate: string | null;
}): {
  current: PeriodWindow;
  previous: PeriodWindow[];
  allPeriods: PeriodWindow[];
} {
  if (params.periods.length > 0) {
    const sorted = [...params.periods].sort((a, b) =>
      a.startDate.localeCompare(b.startDate),
    );
    const windows: PeriodWindow[] = sorted.map((p, idx) => {
      const next = sorted[idx + 1];
      let to = params.todayIso;
      if (next) {
        to =
          next.startDate > p.startDate
            ? addCalendarDays(next.startDate, -1)
            : p.startDate;
      }
      return {
        id: p.id,
        from: p.startDate,
        to,
        isFallback30Days: false,
      };
    });

    const current = windows[windows.length - 1];
    const previous = windows.slice(
      Math.max(0, windows.length - 4),
      windows.length - 1,
    );
    return { current, previous, allPeriods: windows };
  }

  // Fallback: 30-day rolling windows when no salary period exists yet.
  const currentFrom = addCalendarDays(params.todayIso, -29);
  const current: PeriodWindow = {
    id: null,
    from: currentFrom,
    to: params.todayIso,
    isFallback30Days: true,
  };

  const previous: PeriodWindow[] = [];
  if (params.earliestHistoryDate) {
    for (let i = 1; i <= 3; i++) {
      const to = addCalendarDays(currentFrom, -(30 * (i - 1) + 1));
      const from = addCalendarDays(to, -29);
      if (to >= params.earliestHistoryDate) {
        previous.unshift({
          id: null,
          from,
          to,
          isFallback30Days: true,
        });
      }
    }
  }

  return { current, previous, allPeriods: [...previous, current] };
}

/**
 * A1: Spending by category for the current period vs the average of up to 3
 * previous periods. Untracked is kept as its own row. Transfers are never spending.
 */
export function computeCategorySpending(params: {
  transactions: readonly InsightsTransactionInput[];
  periods: readonly PeriodInput[];
  todayIso: string;
  earliestHistoryDate: string | null;
  untrackedCategoryId: string | null;
  untrackedLabel?: string;
}): CategorySpendingSummary {
  const untrackedLabel = params.untrackedLabel ?? "Untracked";
  const { current, previous } = buildPeriodWindows({
    periods: params.periods,
    todayIso: params.todayIso,
    earliestHistoryDate: params.earliestHistoryDate,
  });

  const UNTRACKED_KEY = "__untracked__";
  const resolveBucket = (tx: InsightsTransactionInput) => {
    const isUntracked =
      tx.type === "adjustment" ||
      tx.categoryId === null ||
      tx.categoryIsSystem ||
      (params.untrackedCategoryId !== null &&
        tx.categoryId === params.untrackedCategoryId);
    if (isUntracked || tx.categoryId === null) {
      return {
        key: UNTRACKED_KEY,
        categoryId: params.untrackedCategoryId,
        categoryName: untrackedLabel,
        isUntracked: true,
      };
    }
    return {
      key: tx.categoryId,
      categoryId: tx.categoryId,
      categoryName: tx.categoryName ?? untrackedLabel,
      isUntracked: false,
    };
  };

  const currentTotals = new Map<
    string,
    {
      categoryId: string | null;
      categoryName: string;
      isUntracked: boolean;
      amount: bigint;
    }
  >();

  const prevTotals = new Map<string, bigint>();

  for (const tx of params.transactions) {
    const spend = getTransactionSpendHomeMinor(tx);
    if (spend === 0) continue;

    if (tx.occurredOn >= current.from && tx.occurredOn <= current.to) {
      const bucket = resolveBucket(tx);
      const existing = currentTotals.get(bucket.key);
      if (existing) {
        existing.amount += BigInt(spend);
      } else {
        currentTotals.set(bucket.key, {
          categoryId: bucket.categoryId,
          categoryName: bucket.categoryName,
          isUntracked: bucket.isUntracked,
          amount: BigInt(spend),
        });
      }
      continue;
    }

    for (const prevWin of previous) {
      if (tx.occurredOn >= prevWin.from && tx.occurredOn <= prevWin.to) {
        const bucket = resolveBucket(tx);
        prevTotals.set(
          bucket.key,
          (prevTotals.get(bucket.key) ?? BigInt(0)) + BigInt(spend),
        );
        break;
      }
    }
  }

  let totalSpentBig = BigInt(0);
  for (const item of currentTotals.values()) {
    if (item.amount > BigInt(0)) {
      totalSpentBig += item.amount;
    }
  }
  const totalSpentMinor = toSafeInteger(totalSpentBig, "Total category spend");

  const prevCount = previous.length;
  const rows: CategorySpendingRow[] = [];

  for (const [key, item] of currentTotals.entries()) {
    const currentMinor = toSafeInteger(item.amount, "Category spend");
    // Only show rows with positive spend (or Untracked if non-zero).
    if (currentMinor <= 0 && !item.isUntracked) continue;
    if (currentMinor === 0) continue;

    const sharePercent =
      totalSpentBig > BigInt(0) && item.amount > BigInt(0)
        ? Math.max(
            0,
            Math.min(
              100,
              toSafeInteger(
                divideRoundHalfAwayFromZero(
                  item.amount * BigInt(100),
                  totalSpentBig,
                ),
                "Category share",
              ),
            ),
          )
        : 0;

    let previousAverageMinor: number | null = null;
    let deltaMinor: number | null = null;
    let deltaPercent: number | null = null;

    if (prevCount > 0) {
      const prevSum = prevTotals.get(key) ?? BigInt(0);
      previousAverageMinor = toSafeInteger(
        divideRoundHalfAwayFromZero(prevSum, BigInt(prevCount)),
        "Previous category average",
      );
      deltaMinor = currentMinor - previousAverageMinor;
      if (previousAverageMinor > 0) {
        deltaPercent = toSafeInteger(
          divideRoundHalfAwayFromZero(
            BigInt(deltaMinor) * BigInt(100),
            BigInt(previousAverageMinor),
          ),
          "Category delta percent",
        );
      }
    }

    rows.push({
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      isUntracked: item.isUntracked,
      currentMinor,
      sharePercent,
      previousAverageMinor,
      deltaMinor,
      deltaPercent,
    });
  }

  // Sort normal categories descending by spend; keep Untracked as its own row at the end.
  rows.sort((a, b) => {
    if (a.isUntracked !== b.isUntracked) {
      return a.isUntracked ? 1 : -1;
    }
    if (b.currentMinor !== a.currentMinor) {
      return b.currentMinor - a.currentMinor;
    }
    return a.categoryName.localeCompare(b.categoryName);
  });

  return {
    window: current,
    previousPeriodCount: prevCount,
    totalSpentMinor,
    rows,
  };
}

/**
 * A2: Savings rate per period for the last up to 6 periods.
 * - income: sum of home-currency `income` transactions in the period window.
 * - spending: sum of home-currency `expense` + `adjustment` spending (never transfers).
 * - saved: sum of `pot_entries` (floor + sweep + manual - withdrawals; `invest` excluded).
 * - savingsRatePercent: rounded integer percentage of income, or null if income <= 0.
 */
export function computeSavingsRateByPeriod(params: {
  periods: readonly PeriodInput[];
  transactions: readonly InsightsTransactionInput[];
  potEntries: readonly InsightsPotEntryInput[];
  todayIso: string;
  maxPeriods?: number;
}): PeriodSavingsRateRow[] {
  if (params.periods.length === 0) {
    return [];
  }

  const maxPeriods = params.maxPeriods ?? 6;
  const { allPeriods } = buildPeriodWindows({
    periods: params.periods,
    todayIso: params.todayIso,
    earliestHistoryDate: null,
  });

  const targetPeriods = allPeriods.slice(-maxPeriods);

  return targetPeriods.map((win) => {
    let incomeBig = BigInt(0);
    let spendingBig = BigInt(0);
    let savedBig = BigInt(0);

    for (const tx of params.transactions) {
      if (tx.occurredOn < win.from || tx.occurredOn > win.to) continue;
      if (tx.type === "income" && tx.amountHomeMinor !== null) {
        incomeBig += BigInt(tx.amountHomeMinor);
      } else {
        const spend = getTransactionSpendHomeMinor(tx);
        if (spend !== 0) {
          spendingBig += BigInt(spend);
        }
      }
    }

    for (const entry of params.potEntries) {
      if (entry.kind === "invest") continue;
      const matchesPeriod =
        entry.periodId !== null
          ? entry.periodId === win.id
          : entry.occurredOn >= win.from && entry.occurredOn <= win.to;
      if (matchesPeriod) {
        savedBig += BigInt(entry.amountMinor);
      }
    }

    const incomeMinor = toSafeInteger(incomeBig, "Period income");
    const spendingMinor = toSafeInteger(spendingBig, "Period spending");
    const savedMinor = toSafeInteger(savedBig, "Period saved");

    const savingsRatePercent =
      incomeBig > BigInt(0)
        ? toSafeInteger(
            divideRoundHalfAwayFromZero(savedBig * BigInt(100), incomeBig),
            "Savings rate percent",
          )
        : null;

    return {
      periodId: win.id!,
      startDate: win.from,
      endDate: win.to,
      incomeMinor,
      spendingMinor,
      savedMinor,
      savingsRatePercent,
    };
  });
}

/**
 * A3: Net worth over time (up to last 12 month-end points), derived by walking
 * back from today's account balances + invested total through transaction history
 * and `invest` pot entries, converted at today's exchange rates.
 */
export function computeNetWorthHistory(params: {
  accounts: readonly InsightsAccountSnapshot[];
  transactions: readonly Pick<
    InsightsTransactionInput,
    | "accountId"
    | "type"
    | "amountMinor"
    | "occurredOn"
    | "destinationAccountId"
    | "destinationAmountMinor"
  >[];
  potEntries: readonly Pick<
    InsightsPotEntryInput,
    "kind" | "amountMinor" | "occurredOn"
  >[];
  homeCurrency: string;
  dailyRates: readonly RateQuote[];
  todayIso: string;
  earliestHistoryDate: string | null;
  maxMonths?: number;
}): NetWorthHistory {
  const monthDates = getMonthEndPoints(
    params.todayIso,
    params.maxMonths ?? 12,
    params.earliestHistoryDate,
  );
  // Process newest -> oldest so we walk back linearly in one pass.
  const datesDesc = [...monthDates].reverse();

  const accountById = new Map<string, InsightsAccountSnapshot>();
  const runningBalances = new Map<string, bigint>();
  for (const acc of params.accounts) {
    accountById.set(acc.id, acc);
    runningBalances.set(acc.id, BigInt(acc.balanceMinor));
  }

  let runningInvested = BigInt(0);
  for (const entry of params.potEntries) {
    if (entry.kind === "invest" && entry.occurredOn <= params.todayIso) {
      runningInvested += BigInt(-entry.amountMinor);
    }
  }

  const txsDesc = params.transactions
    .filter((tx) => tx.occurredOn <= params.todayIso)
    .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));

  const investEntriesDesc = params.potEntries
    .filter((e) => e.kind === "invest" && e.occurredOn <= params.todayIso)
    .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));

  const missingCurrencies = new Set<string>();
  const resolvedRates = new Map<
    string,
    ReturnType<typeof resolveCurrencyPairRate>
  >();
  for (const acc of params.accounts) {
    resolvedRates.set(
      acc.id,
      resolveCurrencyPairRate({
        fromCurrency: acc.currency,
        toCurrency: params.homeCurrency,
        homeCurrency: params.homeCurrency,
        fromAccount: acc,
        dailyRates: params.dailyRates,
      }),
    );
  }

  let txIdx = 0;
  let investIdx = 0;
  const pointsDesc: NetWorthPoint[] = [];

  for (const pointDate of datesDesc) {
    // Undo every transaction strictly after `pointDate`.
    while (txIdx < txsDesc.length && txsDesc[txIdx].occurredOn > pointDate) {
      const tx = txsDesc[txIdx];
      txIdx += 1;

      const srcAcc = accountById.get(tx.accountId);
      if (srcAcc) {
        const cur = runningBalances.get(srcAcc.id) ?? BigInt(0);
        const amt = BigInt(tx.amountMinor);
        let forwardDelta = BigInt(0);
        if (srcAcc.type === "credit") {
          if (
            tx.type === "expense" ||
            tx.type === "transfer" ||
            tx.type === "adjustment"
          ) {
            forwardDelta = amt;
          } else if (tx.type === "income") {
            forwardDelta = -amt;
          }
        } else {
          if (tx.type === "income" || tx.type === "adjustment") {
            forwardDelta = amt;
          } else if (tx.type === "expense" || tx.type === "transfer") {
            forwardDelta = -amt;
          }
        }
        runningBalances.set(srcAcc.id, cur - forwardDelta);
      }

      if (tx.type === "transfer" && tx.destinationAccountId) {
        const destAcc = accountById.get(tx.destinationAccountId);
        if (destAcc) {
          const cur = runningBalances.get(destAcc.id) ?? BigInt(0);
          const destAmt = BigInt(tx.destinationAmountMinor ?? tx.amountMinor);
          const forwardDelta = destAcc.type === "credit" ? -destAmt : destAmt;
          runningBalances.set(destAcc.id, cur - forwardDelta);
        }
      }
    }

    // Undo every invest pot entry strictly after `pointDate`.
    while (
      investIdx < investEntriesDesc.length &&
      investEntriesDesc[investIdx].occurredOn > pointDate
    ) {
      const entry = investEntriesDesc[investIdx];
      investIdx += 1;
      runningInvested -= BigInt(-entry.amountMinor);
    }

    let assetsBig = BigInt(0);
    let creditOwedBig = BigInt(0);

    for (const acc of params.accounts) {
      const bal = runningBalances.get(acc.id) ?? BigInt(0);
      if (bal === BigInt(0)) continue;

      const rate = resolvedRates.get(acc.id);
      if (!rate) {
        missingCurrencies.add(acc.currency);
        continue;
      }

      const balNum = toSafeInteger(bal, "Historical account balance");
      const homeMinor = convertMinorUnitsRational(
        balNum,
        acc.currency,
        params.homeCurrency,
        rate.rate,
      );

      if (acc.type === "credit") {
        creditOwedBig += BigInt(homeMinor);
      } else {
        assetsBig += BigInt(homeMinor);
      }
    }

    const netWorthBig = assetsBig - creditOwedBig + runningInvested;

    pointsDesc.push({
      date: pointDate,
      monthKey: pointDate.slice(0, 7),
      netWorthMinor: toSafeInteger(netWorthBig, "Net worth"),
      assetsMinor: toSafeInteger(assetsBig, "Assets"),
      creditOwedMinor: toSafeInteger(creditOwedBig, "Credit owed"),
      investedMinor: toSafeInteger(runningInvested, "Invested total"),
    });
  }

  return {
    points: pointsDesc.reverse(),
    incomplete: missingCurrencies.size > 0,
    missingRateCurrencies: Array.from(missingCurrencies).sort(),
  };
}

/**
 * A4: Pure what-if projection for "save X more per month".
 */
export function computeGoalWhatIfProjection(params: {
  remainingMinor: number;
  currentAverageMonthlyGrowthMinor: number;
  extraMonthlySavingMinor: number;
  baselineProjectedFinishDate: string | null;
  targetDate: string;
  todayIso: string;
}): GoalWhatIfResult {
  const effectiveMonthlyGrowthMinor = toSafeInteger(
    BigInt(params.currentAverageMonthlyGrowthMinor) +
      BigInt(Math.max(0, params.extraMonthlySavingMinor)),
    "Effective monthly growth",
  );

  if (params.remainingMinor <= 0) {
    return {
      effectiveMonthlyGrowthMinor,
      projectedFinishDate: params.todayIso,
      status: "on_track",
      daysEarlier: 0,
    };
  }

  if (effectiveMonthlyGrowthMinor <= 0) {
    return {
      effectiveMonthlyGrowthMinor,
      projectedFinishDate: null,
      status: "behind",
      daysEarlier: null,
    };
  }

  const daysNeededBig = ceilDivBigInt(
    BigInt(params.remainingMinor) * BigInt(30),
    BigInt(effectiveMonthlyGrowthMinor),
  );
  const maxDays = BigInt(365 * 100);
  if (daysNeededBig > maxDays) {
    return {
      effectiveMonthlyGrowthMinor,
      projectedFinishDate: null,
      status: "behind",
      daysEarlier: null,
    };
  }

  const projectedFinishDate = addCalendarDays(
    params.todayIso,
    Number(daysNeededBig),
  );
  const status =
    projectedFinishDate <= params.targetDate ? "on_track" : "behind";

  const daysEarlier =
    params.baselineProjectedFinishDate !== null
      ? diffCalendarDays(projectedFinishDate, params.baselineProjectedFinishDate)
      : null;

  return {
    effectiveMonthlyGrowthMinor,
    projectedFinishDate,
    status,
    daysEarlier,
  };
}

/**
 * C: Streak — consecutive ISO weeks (in user's local calendar dates) with at
 * least one transaction or catch-up. The current week counts once it has
 * activity, and a week in progress without activity yet does not break the streak.
 */
export function computeStreak(params: {
  activityDates: readonly string[];
  todayIso: string;
}): StreakSummary {
  const currentBounds = getIsoWeekBounds(params.todayIso);
  const activeMondays = new Set<string>();

  for (const dateStr of params.activityDates) {
    if (dateStr > params.todayIso) continue;
    try {
      activeMondays.add(getIsoWeekBounds(dateStr).mondayIso);
    } catch {
      // Ignore malformed dates defensively
    }
  }

  const hasActivityThisWeek = activeMondays.has(currentBounds.mondayIso);
  let cursor = hasActivityThisWeek
    ? currentBounds.mondayIso
    : addCalendarDays(currentBounds.mondayIso, -7);

  let currentWeeks = 0;
  while (activeMondays.has(cursor)) {
    currentWeeks += 1;
    cursor = addCalendarDays(cursor, -7);
  }

  return {
    currentWeeks,
    hasActivityThisWeek,
    currentWeekKey: currentBounds.weekKey,
  };
}

/**
 * B: Weekly recap — spent this week vs previous week, saved this week,
 * goal movement in days, one calm plain-language insight, and Home visibility
 * (Friday..Sunday until dismissed for that ISO week).
 */
export function computeWeeklyRecap(params: {
  transactions: readonly InsightsTransactionInput[];
  potEntries: readonly InsightsPotEntryInput[];
  todayIso: string;
  dismissedRecapWeek: string | null;
  goalRemainingMinor: number | null;
  averageMonthlyPotGrowthMinor: number;
  untrackedCategoryId: string | null;
}): WeeklyRecapSummary {
  const bounds = getIsoWeekBounds(params.todayIso);
  const weekStart = bounds.mondayIso;
  const weekEnd = params.todayIso;
  const previousWeekStart = addCalendarDays(weekStart, -7);
  const previousWeekEnd = addCalendarDays(weekStart, -1);

  let spentThisBig = BigInt(0);
  let spentPrevBig = BigInt(0);
  let untrackedThisBig = BigInt(0);

  const thisWeekByCat = new Map<string, { name: string; amount: bigint }>();
  const prevWeekByCat = new Map<string, bigint>();

  for (const tx of params.transactions) {
    const spend = getTransactionSpendHomeMinor(tx);
    if (spend === 0) continue;

    const isUntracked =
      tx.type === "adjustment" ||
      tx.categoryId === null ||
      tx.categoryIsSystem ||
      (params.untrackedCategoryId !== null &&
        tx.categoryId === params.untrackedCategoryId);

    if (tx.occurredOn >= weekStart && tx.occurredOn <= weekEnd) {
      spentThisBig += BigInt(spend);
      if (isUntracked) {
        untrackedThisBig += BigInt(spend);
      } else {
        const existing = thisWeekByCat.get(tx.categoryId!);
        if (existing) {
          existing.amount += BigInt(spend);
        } else {
          thisWeekByCat.set(tx.categoryId!, {
            name: tx.categoryName ?? "Category",
            amount: BigInt(spend),
          });
        }
      }
    } else if (
      tx.occurredOn >= previousWeekStart &&
      tx.occurredOn <= previousWeekEnd
    ) {
      spentPrevBig += BigInt(spend);
      if (!isUntracked && tx.categoryId) {
        prevWeekByCat.set(
          tx.categoryId,
          (prevWeekByCat.get(tx.categoryId) ?? BigInt(0)) + BigInt(spend),
        );
      }
    }
  }

  let savedThisBig = BigInt(0);
  for (const entry of params.potEntries) {
    if (entry.kind === "invest") continue;
    if (entry.occurredOn >= weekStart && entry.occurredOn <= weekEnd) {
      savedThisBig += BigInt(entry.amountMinor);
    }
  }

  const spentThisWeekMinor = toSafeInteger(spentThisBig, "Weekly spend");
  const spentPreviousWeekMinor = toSafeInteger(
    spentPrevBig,
    "Previous weekly spend",
  );
  const spentDeltaMinor = spentThisWeekMinor - spentPreviousWeekMinor;
  const savedThisWeekMinor = toSafeInteger(savedThisBig, "Weekly saved");

  // Goal movement in days: compare projected finish now vs before this week's net pot change.
  let goalMovementDays: number | null = null;
  if (
    params.goalRemainingMinor !== null &&
    params.averageMonthlyPotGrowthMinor > 0
  ) {
    const growthBig = BigInt(params.averageMonthlyPotGrowthMinor);
    const remNowBig = BigInt(Math.max(0, params.goalRemainingMinor));
    const remBeforeBig =
      remNowBig + savedThisBig > BigInt(0)
        ? remNowBig + savedThisBig
        : BigInt(0);
    const daysNow = ceilDivBigInt(remNowBig * BigInt(30), growthBig);
    const daysBefore = ceilDivBigInt(remBeforeBig * BigInt(30), growthBig);
    goalMovementDays = toSafeInteger(
      daysBefore - daysNow,
      "Goal movement days",
    );
  }

  // Pick one calm, plain-language insight by deterministic priority.
  let insight: WeeklyRecapInsight = { kind: "steady" };

  if (spentThisWeekMinor <= 0 && savedThisWeekMinor === 0) {
    insight = { kind: "no_activity" };
  } else {
    const untrackedPct =
      spentThisBig > BigInt(0) && untrackedThisBig > BigInt(0)
        ? toSafeInteger(
            divideRoundHalfAwayFromZero(
              untrackedThisBig * BigInt(100),
              spentThisBig,
            ),
            "Untracked share",
          )
        : 0;

    if (untrackedPct >= 25) {
      insight = { kind: "untracked_high", untrackedPercent: untrackedPct };
    } else {
      let biggestIncrease: { name: string; delta: bigint } | null = null;
      for (const [catId, info] of thisWeekByCat.entries()) {
        const prevAmt = prevWeekByCat.get(catId) ?? BigInt(0);
        const delta = info.amount - prevAmt;
        if (delta > BigInt(0)) {
          if (!biggestIncrease || delta > biggestIncrease.delta) {
            biggestIncrease = { name: info.name, delta };
          }
        }
      }

      if (
        biggestIncrease &&
        spentThisBig > BigInt(0) &&
        biggestIncrease.delta * BigInt(100) >= spentThisBig * BigInt(10)
      ) {
        insight = {
          kind: "category_increase",
          categoryName: biggestIncrease.name,
          deltaMinor: toSafeInteger(biggestIncrease.delta, "Category increase"),
        };
      } else if (
        spentPreviousWeekMinor > 0 &&
        spentThisWeekMinor < spentPreviousWeekMinor
      ) {
        insight = {
          kind: "spending_lower",
          savedDiffMinor: spentPreviousWeekMinor - spentThisWeekMinor,
        };
      } else if (savedThisWeekMinor > 0) {
        insight = {
          kind: "saved_this_week",
          savedMinor: savedThisWeekMinor,
        };
      }
    }
  }

  const showOnHome =
    bounds.isoWeekday >= 5 && params.dismissedRecapWeek !== bounds.weekKey;

  return {
    weekKey: bounds.weekKey,
    weekStart,
    weekEnd,
    previousWeekStart,
    previousWeekEnd,
    spentThisWeekMinor,
    spentPreviousWeekMinor,
    spentDeltaMinor,
    savedThisWeekMinor,
    goalMovementDays,
    insight,
    showOnHome,
  };
}

/**
 * D: Selects the highest uncelebrated milestone threshold <= `value`, or null.
 */
export function selectPendingMilestone<T extends number>(params: {
  value: number;
  thresholds: readonly T[];
  lastCelebrated: number;
}): T | null {
  let chosen: T | null = null;
  for (const threshold of params.thresholds) {
    if (threshold <= params.value && threshold > params.lastCelebrated) {
      if (chosen === null || threshold > chosen) {
        chosen = threshold;
      }
    }
  }
  return chosen;
}
