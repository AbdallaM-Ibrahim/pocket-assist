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
  /** Local YYYY-MM-DD creation date; account contributes nothing before this date. */
  createdOn?: string;
}

export interface CategorySpendingRow {
  categoryId: string | null;
  categoryName: string;
  isUntracked: boolean;
  currentMinor: number;
  /** Rounded percentage 0..100, or null when current window is incomplete. */
  sharePercent: number | null;
  previousAverageMinor: number | null;
  deltaMinor: number | null;
  deltaPercent: number | null;
}

export interface CategorySpendingSummary {
  window: PeriodWindow;
  previousPeriodCount: number;
  totalSpentMinor: number;
  rows: CategorySpendingRow[];
  incomplete: boolean;
  missingRatePairs: string[];
}

export interface PeriodSavingsRateRow {
  periodId: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  incomeMinor: number;
  spendingMinor: number;
  savedMinor: number;
  /** Rounded integer percentage of income, or null if income <= 0 or incomplete. */
  savingsRatePercent: number | null;
  incomplete: boolean;
  missingRatePairs: string[];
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
  missingRatePairs: string[];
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
  | { kind: "no_spending" }
  | { kind: "untracked_high"; untrackedPercent: number }
  | {
      kind: "category_increase";
      categoryName: string;
      deltaMinor: number;
    }
  | { kind: "spending_lower"; savedDiffMinor: number }
  | { kind: "saved_this_week"; savedMinor: number }
  | { kind: "steady" };

export type WeeklyRecapComparison =
  | "comparable"
  | "no_same_days_spend"
  | "unavailable"
  | "none";

export interface WeeklyRecapSummary {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  previousWeekStart: string;
  previousWeekEnd: string;
  spentThisWeekMinor: number;
  spentPreviousWeekMinor: number;
  previousWeekComparison: WeeklyRecapComparison;
  spentDeltaMinor: number | null;
  savedThisWeekMinor: number;
  /** Positive = projected finish moved earlier by N days; negative = later; null = no goal/projection. */
  goalMovementDays: number | null;
  /** Null when incomplete rates prevent a reliable insight. */
  insight: WeeklyRecapInsight | null;
  incomplete: boolean;
  missingRatePairs: string[];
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
 * previous periods. Untracked is kept as its own row with positive corrections
 * netted against Untracked spending within each window (floored at zero).
 * Categories with spending only in previous periods are included with 0 current spend.
 * Transfers are never spending. Missing exchange rates mark the metric incomplete
 * and withhold dependent shares/comparisons.
 */
export function computeCategorySpending(params: {
  transactions: readonly InsightsTransactionInput[];
  periods: readonly PeriodInput[];
  todayIso: string;
  earliestHistoryDate: string | null;
  untrackedCategoryId: string | null;
  untrackedLabel?: string;
  homeCurrency?: string;
}): CategorySpendingSummary {
  const untrackedLabel = params.untrackedLabel ?? "Untracked";
  const homeCurrency = params.homeCurrency ?? "EGP";
  const builtWindows = buildPeriodWindows({
    periods: params.periods,
    todayIso: params.todayIso,
    earliestHistoryDate: params.earliestHistoryDate,
  });

  // E5: When the current period is younger than 7 days, show the last 30 days instead.
  const currentPeriodAgeDays =
    diffCalendarDays(builtWindows.current.from, params.todayIso) + 1;
  const effectiveWindows =
    !builtWindows.current.isFallback30Days && currentPeriodAgeDays < 7
      ? buildPeriodWindows({
          periods: [],
          todayIso: params.todayIso,
          earliestHistoryDate: params.earliestHistoryDate,
        })
      : builtWindows;
  const current = effectiveWindows.current;
  // Withhold previous-window comparisons while the 30-day fallback is active.
  const previous = current.isFallback30Days ? [] : effectiveWindows.previous;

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

  const bucketMeta = new Map<
    string,
    {
      categoryId: string | null;
      categoryName: string;
      isUntracked: boolean;
    }
  >();

  const currentTotals = new Map<string, bigint>();
  // Per-previous-period totals so Untracked is floored at 0 within each window independently.
  const prevWindowTotals: Map<string, bigint>[] = previous.map(
    () => new Map<string, bigint>(),
  );

  let currentIncomplete = false;
  let prevIncomplete = false;
  const missingPairs = new Set<string>();

  for (const tx of params.transactions) {
    if (tx.type !== "expense" && tx.type !== "adjustment") continue;

    const inCurrent =
      tx.occurredOn >= current.from && tx.occurredOn <= current.to;
    if (inCurrent) {
      if (tx.amountHomeMinor === null) {
        currentIncomplete = true;
        missingPairs.add(`${tx.currency}->${homeCurrency}`);
        continue;
      }
      const spend = getTransactionSpendHomeMinor(tx);
      if (spend === 0) continue;
      const bucket = resolveBucket(tx);
      if (!bucketMeta.has(bucket.key)) {
        bucketMeta.set(bucket.key, {
          categoryId: bucket.categoryId,
          categoryName: bucket.categoryName,
          isUntracked: bucket.isUntracked,
        });
      }
      currentTotals.set(
        bucket.key,
        (currentTotals.get(bucket.key) ?? BigInt(0)) + BigInt(spend),
      );
      continue;
    }

    for (let pIdx = 0; pIdx < previous.length; pIdx++) {
      const prevWin = previous[pIdx];
      if (tx.occurredOn >= prevWin.from && tx.occurredOn <= prevWin.to) {
        if (tx.amountHomeMinor === null) {
          prevIncomplete = true;
          missingPairs.add(`${tx.currency}->${homeCurrency}`);
          break;
        }
        const spend = getTransactionSpendHomeMinor(tx);
        if (spend === 0) break;
        const bucket = resolveBucket(tx);
        if (!bucketMeta.has(bucket.key)) {
          bucketMeta.set(bucket.key, {
            categoryId: bucket.categoryId,
            categoryName: bucket.categoryName,
            isUntracked: bucket.isUntracked,
          });
        }
        const winMap = prevWindowTotals[pIdx];
        winMap.set(
          bucket.key,
          (winMap.get(bucket.key) ?? BigInt(0)) + BigInt(spend),
        );
        break;
      }
    }
  }

  // N7: Floor Untracked at zero within each window independently.
  if (currentTotals.has(UNTRACKED_KEY)) {
    const raw = currentTotals.get(UNTRACKED_KEY)!;
    currentTotals.set(UNTRACKED_KEY, raw > BigInt(0) ? raw : BigInt(0));
  }

  const prevTotals = new Map<string, bigint>();
  for (const winMap of prevWindowTotals) {
    if (winMap.has(UNTRACKED_KEY)) {
      const raw = winMap.get(UNTRACKED_KEY)!;
      winMap.set(UNTRACKED_KEY, raw > BigInt(0) ? raw : BigInt(0));
    }
    for (const [key, amount] of winMap.entries()) {
      if (amount > BigInt(0)) {
        prevTotals.set(key, (prevTotals.get(key) ?? BigInt(0)) + amount);
      }
    }
  }

  let totalSpentBig = BigInt(0);
  for (const amount of currentTotals.values()) {
    if (amount > BigInt(0)) {
      totalSpentBig += amount;
    }
  }
  const totalSpentMinor = toSafeInteger(totalSpentBig, "Total category spend");

  const prevCount = previous.length;
  const incomplete = currentIncomplete || prevIncomplete;
  const rows: CategorySpendingRow[] = [];

  for (const [key, meta] of bucketMeta.entries()) {
    const currentAmountBig = currentTotals.get(key) ?? BigInt(0);
    const currentMinor = toSafeInteger(
      currentAmountBig > BigInt(0) ? currentAmountBig : BigInt(0),
      "Category spend",
    );

    const prevSum = prevTotals.get(key) ?? BigInt(0);
    const hasPreviousSpend = prevCount > 0 && prevSum > BigInt(0);

    // Include categories with positive current spend OR positive previous-period spend (N7).
    if (currentMinor <= 0 && !hasPreviousSpend) {
      continue;
    }

    const sharePercent = currentIncomplete
      ? null
      : totalSpentBig > BigInt(0) && currentAmountBig > BigInt(0)
        ? Math.max(
            0,
            Math.min(
              100,
              toSafeInteger(
                divideRoundHalfAwayFromZero(
                  currentAmountBig * BigInt(100),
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

    if (prevCount > 0 && !prevIncomplete) {
      previousAverageMinor = toSafeInteger(
        divideRoundHalfAwayFromZero(prevSum, BigInt(prevCount)),
        "Previous category average",
      );
      if (!currentIncomplete) {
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
    }

    rows.push({
      categoryId: meta.categoryId,
      categoryName: meta.categoryName,
      isUntracked: meta.isUntracked,
      currentMinor,
      sharePercent,
      previousAverageMinor,
      deltaMinor,
      deltaPercent,
    });
  }

  // Sort normal categories descending by current spend (then previous avg); keep Untracked at the end.
  rows.sort((a, b) => {
    if (a.isUntracked !== b.isUntracked) {
      return a.isUntracked ? 1 : -1;
    }
    if (b.currentMinor !== a.currentMinor) {
      return b.currentMinor - a.currentMinor;
    }
    const prevDiff = (b.previousAverageMinor ?? 0) - (a.previousAverageMinor ?? 0);
    if (prevDiff !== 0) {
      return prevDiff;
    }
    return a.categoryName.localeCompare(b.categoryName);
  });

  return {
    window: current,
    previousPeriodCount: prevCount,
    totalSpentMinor,
    rows,
    incomplete,
    missingRatePairs: Array.from(missingPairs).sort(),
  };
}

/**
 * A2: Savings rate per period for the last up to 6 periods.
 * N1: A period's sweep entry is the leftover of the PREVIOUS period and is
 * attributed to it; the floor belongs to the new period.
 * Saved for a period = its floor + the sweep recorded at the next payday +
 * manual additions - withdrawals during it (`invest` excluded).
 * The current (open) period is flagged `isCurrent: true`.
 * N2: Missing exchange rates mark the period row incomplete and withhold percentage
 * if income is incomplete.
 */
export function computeSavingsRateByPeriod(params: {
  periods: readonly PeriodInput[];
  transactions: readonly InsightsTransactionInput[];
  potEntries: readonly InsightsPotEntryInput[];
  todayIso: string;
  homeCurrency?: string;
  maxPeriods?: number;
}): PeriodSavingsRateRow[] {
  if (params.periods.length === 0) {
    return [];
  }

  const homeCurrency = params.homeCurrency ?? "EGP";
  const maxPeriods = params.maxPeriods ?? 6;
  const { allPeriods } = buildPeriodWindows({
    periods: params.periods,
    todayIso: params.todayIso,
    earliestHistoryDate: null,
  });

  const startIndex = Math.max(0, allPeriods.length - maxPeriods);
  const rows: PeriodSavingsRateRow[] = [];

  for (let i = startIndex; i < allPeriods.length; i++) {
    const win = allPeriods[i];
    const nextPeriodId = allPeriods[i + 1]?.id ?? null;
    const isCurrent = i === allPeriods.length - 1;

    let incomeBig = BigInt(0);
    let normalSpendingBig = BigInt(0);
    let untrackedSpendingBig = BigInt(0);
    let savedBig = BigInt(0);
    let incomeIncomplete = false;
    let spendingIncomplete = false;
    const missingPairs = new Set<string>();

    for (const tx of params.transactions) {
      if (tx.occurredOn < win.from || tx.occurredOn > win.to) continue;
      if (tx.type === "income") {
        if (tx.amountHomeMinor === null) {
          incomeIncomplete = true;
          missingPairs.add(`${tx.currency}->${homeCurrency}`);
        } else {
          incomeBig += BigInt(tx.amountHomeMinor);
        }
      } else if (tx.type === "expense" || tx.type === "adjustment") {
        if (tx.amountHomeMinor === null) {
          spendingIncomplete = true;
          missingPairs.add(`${tx.currency}->${homeCurrency}`);
        } else {
          const spend = getTransactionSpendHomeMinor(tx);
          if (spend !== 0) {
            const isUntracked =
              tx.type === "adjustment" ||
              tx.categoryId === null ||
              tx.categoryIsSystem;
            if (isUntracked) {
              untrackedSpendingBig += BigInt(spend);
            } else {
              normalSpendingBig += BigInt(spend);
            }
          }
        }
      }
    }

    const spendingBig =
      normalSpendingBig +
      (untrackedSpendingBig > BigInt(0) ? untrackedSpendingBig : BigInt(0));

    for (const entry of params.potEntries) {
      if (entry.kind === "invest") continue;
      if (entry.kind === "sweep") {
        // N1: Sweep recorded at the NEXT payday belongs to THIS (previous) period.
        if (nextPeriodId !== null && entry.periodId === nextPeriodId) {
          savedBig += BigInt(entry.amountMinor);
        }
        continue;
      }
      // floor, manual, withdraw belong to this period.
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
    const incomplete = incomeIncomplete || spendingIncomplete;

    const savingsRatePercent =
      !incomeIncomplete && incomeBig > BigInt(0)
        ? toSafeInteger(
            divideRoundHalfAwayFromZero(savedBig * BigInt(100), incomeBig),
            "Savings rate percent",
          )
        : null;

    rows.push({
      periodId: win.id!,
      startDate: win.from,
      endDate: win.to,
      isCurrent,
      incomeMinor,
      spendingMinor,
      savedMinor,
      savingsRatePercent,
      incomplete,
      missingRatePairs: Array.from(missingPairs).sort(),
    });
  }

  return rows;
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
  const missingPairs = new Set<string>();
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
      // N6: An account contributes nothing before its creation date.
      if (acc.createdOn && pointDate < acc.createdOn) {
        continue;
      }

      const bal = runningBalances.get(acc.id) ?? BigInt(0);
      if (bal === BigInt(0)) continue;

      const rate = resolvedRates.get(acc.id);
      if (!rate) {
        missingCurrencies.add(acc.currency);
        missingPairs.add(`${acc.currency}->${params.homeCurrency}`);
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
    incomplete: missingPairs.size > 0,
    missingRateCurrencies: Array.from(missingCurrencies).sort(),
    missingRatePairs: Array.from(missingPairs).sort(),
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
 * B: Weekly recap — spent this week so far vs the same weekdays of the previous
 * week, saved this week, goal movement in days (using unclamped true remaining
 * at both ends before clamping), one calm plain-language insight, and Home
 * visibility (Friday..Sunday until dismissed for that ISO week).
 */
export function computeWeeklyRecap(params: {
  transactions: readonly InsightsTransactionInput[];
  potEntries: readonly InsightsPotEntryInput[];
  todayIso: string;
  dismissedRecapWeek: string | null;
  goalRemainingMinor?: number | null;
  goalTargetMinor?: number | null;
  goalProgressMinor?: number | null;
  averageMonthlyPotGrowthMinor: number;
  untrackedCategoryId: string | null;
  homeCurrency?: string;
  hasActivityThisWeek?: boolean;
  /** User's sign-in account creation date (local YYYY-MM-DD in user's timezone). */
  accountCreatedOn?: string | null;
}): WeeklyRecapSummary {
  const homeCurrency = params.homeCurrency ?? "EGP";
  const bounds = getIsoWeekBounds(params.todayIso);
  const weekStart = bounds.mondayIso;
  const weekEnd = params.todayIso;
  // N9: Compare this week so far with the same weekdays of the previous week.
  const previousWeekStart = addCalendarDays(weekStart, -7);
  const previousWeekEnd = addCalendarDays(weekEnd, -7);
  const previousWeekFullEnd = addCalendarDays(weekStart, -1);

  let normalThisBig = BigInt(0);
  let untrackedThisRawBig = BigInt(0);
  let normalPrevBig = BigInt(0);
  let untrackedPrevRawBig = BigInt(0);
  let normalPrevOtherDaysBig = BigInt(0);
  let untrackedPrevOtherDaysRawBig = BigInt(0);
  let hasAnyTxThisWeek = false;
  let thisWeekIncomplete = false;
  let prevWeekSameDaysIncomplete = false;
  const missingPairs = new Set<string>();

  const thisWeekByCat = new Map<string, { name: string; amount: bigint }>();
  const prevWeekByCat = new Map<string, bigint>();

  for (const tx of params.transactions) {
    const inThisWeek = tx.occurredOn >= weekStart && tx.occurredOn <= weekEnd;
    if (inThisWeek) {
      hasAnyTxThisWeek = true;
    }

    if (tx.type !== "expense" && tx.type !== "adjustment") continue;

    const inPrevWeekSameDays =
      tx.occurredOn >= previousWeekStart && tx.occurredOn <= previousWeekEnd;
    const inPrevWeekOtherDays =
      tx.occurredOn > previousWeekEnd && tx.occurredOn <= previousWeekFullEnd;
    if (!inThisWeek && !inPrevWeekSameDays && !inPrevWeekOtherDays) continue;

    if (tx.amountHomeMinor === null) {
      if (inThisWeek) {
        thisWeekIncomplete = true;
        missingPairs.add(`${tx.currency}->${homeCurrency}`);
      } else if (inPrevWeekSameDays) {
        prevWeekSameDaysIncomplete = true;
        missingPairs.add(`${tx.currency}->${homeCurrency}`);
      }
      continue;
    }

    const spend = getTransactionSpendHomeMinor(tx);
    if (spend === 0) continue;

    const isUntracked =
      tx.type === "adjustment" ||
      tx.categoryId === null ||
      tx.categoryIsSystem ||
      (params.untrackedCategoryId !== null &&
        tx.categoryId === params.untrackedCategoryId);

    if (inThisWeek) {
      if (isUntracked) {
        untrackedThisRawBig += BigInt(spend);
      } else {
        normalThisBig += BigInt(spend);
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
    } else if (inPrevWeekSameDays) {
      if (isUntracked) {
        untrackedPrevRawBig += BigInt(spend);
      } else {
        normalPrevBig += BigInt(spend);
        if (tx.categoryId) {
          prevWeekByCat.set(
            tx.categoryId,
            (prevWeekByCat.get(tx.categoryId) ?? BigInt(0)) + BigInt(spend),
          );
        }
      }
    } else if (inPrevWeekOtherDays) {
      if (isUntracked) {
        untrackedPrevOtherDaysRawBig += BigInt(spend);
      } else {
        normalPrevOtherDaysBig += BigInt(spend);
      }
    }
  }

  // N7: Floor Untracked at zero within each window independently so recap matches categories.
  const untrackedThisBig =
    untrackedThisRawBig > BigInt(0) ? untrackedThisRawBig : BigInt(0);
  const untrackedPrevBig =
    untrackedPrevRawBig > BigInt(0) ? untrackedPrevRawBig : BigInt(0);
  const untrackedPrevOtherDaysBig =
    untrackedPrevOtherDaysRawBig > BigInt(0)
      ? untrackedPrevOtherDaysRawBig
      : BigInt(0);
  const spentThisBig = normalThisBig + untrackedThisBig;
  const spentPrevBig = normalPrevBig + untrackedPrevBig;
  const spentPrevOtherDaysBig =
    normalPrevOtherDaysBig + untrackedPrevOtherDaysBig;

  let savedThisBig = BigInt(0);
  let hasAnyPotThisWeek = false;
  for (const entry of params.potEntries) {
    if (entry.occurredOn >= weekStart && entry.occurredOn <= weekEnd) {
      hasAnyPotThisWeek = true;
      if (entry.kind !== "invest") {
        savedThisBig += BigInt(entry.amountMinor);
      }
    }
  }

  const spentThisWeekMinor = toSafeInteger(spentThisBig, "Weekly spend");
  const spentPreviousWeekMinor = toSafeInteger(
    spentPrevBig,
    "Previous weekly spend",
  );

  const incomplete = thisWeekIncomplete || prevWeekSameDaysIncomplete;

  // Compare against last week only when the sign-in account existed by the end of last week;
  // when a missing exchange rate affects last week's same-days spending, mark comparison unavailable;
  // when last week had no spend on the same weekdays but had spend on other days, distinguish it.
  let previousWeekComparison: WeeklyRecapComparison = "comparable";
  if (
    params.accountCreatedOn !== undefined &&
    (params.accountCreatedOn === null ||
      params.accountCreatedOn > previousWeekFullEnd)
  ) {
    previousWeekComparison = "none";
  } else if (prevWeekSameDaysIncomplete) {
    previousWeekComparison = "unavailable";
  } else if (
    spentPreviousWeekMinor === 0 &&
    spentPrevOtherDaysBig > BigInt(0)
  ) {
    previousWeekComparison = "no_same_days_spend";
  }

  const spentDeltaMinor =
    incomplete || previousWeekComparison !== "comparable"
      ? null
      : spentThisWeekMinor - spentPreviousWeekMinor;
  const savedThisWeekMinor = toSafeInteger(savedThisBig, "Weekly saved");

  // N9: Goal movement uses the true remaining amount at both ends before clamping.
  let goalMovementDays: number | null = null;
  let trueRemNowBig: bigint | null = null;
  if (
    params.goalTargetMinor !== undefined &&
    params.goalTargetMinor !== null &&
    params.goalProgressMinor !== undefined &&
    params.goalProgressMinor !== null
  ) {
    trueRemNowBig =
      BigInt(params.goalTargetMinor) - BigInt(params.goalProgressMinor);
  } else if (
    params.goalRemainingMinor !== undefined &&
    params.goalRemainingMinor !== null
  ) {
    trueRemNowBig = BigInt(params.goalRemainingMinor);
  }

  if (trueRemNowBig !== null && params.averageMonthlyPotGrowthMinor > 0) {
    const growthBig = BigInt(params.averageMonthlyPotGrowthMinor);
    const remNowClamped =
      trueRemNowBig > BigInt(0) ? trueRemNowBig : BigInt(0);
    const trueRemBeforeBig = trueRemNowBig + savedThisBig;
    const remBeforeClamped =
      trueRemBeforeBig > BigInt(0) ? trueRemBeforeBig : BigInt(0);
    const daysNow = ceilDivBigInt(remNowClamped * BigInt(30), growthBig);
    const daysBefore = ceilDivBigInt(remBeforeClamped * BigInt(30), growthBig);
    goalMovementDays = toSafeInteger(
      daysBefore - daysNow,
      "Goal movement days",
    );
  }

  // Pick one calm, plain-language insight by deterministic priority (withheld when incomplete).
  const hasAnyActivity =
    Boolean(params.hasActivityThisWeek) ||
    hasAnyTxThisWeek ||
    hasAnyPotThisWeek;

  let insight: WeeklyRecapInsight | null = null;

  if (!incomplete) {
    if (!hasAnyActivity) {
      insight = { kind: "no_activity" };
    } else if (spentThisWeekMinor <= 0) {
      insight = { kind: "no_spending" };
    } else {
      insight = { kind: "steady" };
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
          previousWeekComparison === "comparable" &&
          biggestIncrease &&
          spentThisBig > BigInt(0) &&
          biggestIncrease.delta * BigInt(100) >= spentThisBig * BigInt(10)
        ) {
          insight = {
            kind: "category_increase",
            categoryName: biggestIncrease.name,
            deltaMinor: toSafeInteger(
              biggestIncrease.delta,
              "Category increase",
            ),
          };
        } else if (
          previousWeekComparison === "comparable" &&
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
    previousWeekComparison,
    spentDeltaMinor,
    savedThisWeekMinor,
    goalMovementDays,
    insight,
    incomplete,
    missingRatePairs: Array.from(missingPairs).sort(),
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

/**
 * N10: Selects the highest uncelebrated goal milestone using exact integer
 * progress comparison (`progress * 100 >= target * threshold`), so 9950 of
 * 10000 never rounds up to 100%.
 */
export function selectPendingGoalMilestone(params: {
  progressMinor: number;
  targetAmountMinor: number;
  lastCelebrated: number;
}): (typeof GOAL_MILESTONES)[number] | null {
  if (params.targetAmountMinor <= 0 || params.progressMinor <= 0) {
    return null;
  }
  const progressScaled = BigInt(params.progressMinor) * BigInt(100);
  const targetBig = BigInt(params.targetAmountMinor);
  let chosen: (typeof GOAL_MILESTONES)[number] | null = null;
  for (const threshold of GOAL_MILESTONES) {
    if (
      threshold > params.lastCelebrated &&
      progressScaled >= targetBig * BigInt(threshold)
    ) {
      if (chosen === null || threshold > chosen) {
        chosen = threshold;
      }
    }
  }
  return chosen;
}
