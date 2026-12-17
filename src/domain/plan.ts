import type { AccountType } from "./accounts";
import { addCalendarDays, diffCalendarDays } from "./dates";
import { divideRoundHalfAwayFromZero } from "./exchange";
import { toSafeInteger } from "./money";

export interface SafeToSpendBreakdown {
  spendableCashMinor: number;
  potBalanceMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
}

export interface SafeToSpendResult {
  safeToSpendMinor: number;
  perDayMinor: number;
  daysUntilSalary: number;
  breakdown: SafeToSpendBreakdown;
}

/**
 * Core Safe-to-Spend formula (all values in home currency minor units):
 *   safeToSpend = spendableCash - potBalance - billsReserved - creditOwed - setAsides
 *   perDay      = safeToSpend / max(1, daysUntilSalary)
 */
export function computeSafeToSpend(params: {
  spendableCashMinor: number;
  potBalanceMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  todayIso: string;
  nextSalaryDate: string | null;
}): SafeToSpendResult {
  const spendable = BigInt(params.spendableCashMinor);
  const pot = BigInt(params.potBalanceMinor);
  const bills = BigInt(Math.max(0, params.billsReservedMinor));
  const credit = BigInt(Math.max(0, params.creditOwedMinor));
  const setAsides = BigInt(Math.max(0, params.setAsidesMinor));

  const safeToSpend = spendable - pot - bills - credit - setAsides;
  const safeToSpendMinor = toSafeInteger(safeToSpend, "Safe to spend");

  const rawDays =
    params.nextSalaryDate !== null
      ? diffCalendarDays(params.todayIso, params.nextSalaryDate)
      : 1;
  const daysUntilSalary = Math.max(1, rawDays);

  const perDayMinor = toSafeInteger(
    divideRoundHalfAwayFromZero(safeToSpend, BigInt(daysUntilSalary)),
    "Per-day allowance",
  );

  return {
    safeToSpendMinor,
    perDayMinor,
    daysUntilSalary,
    breakdown: {
      spendableCashMinor: params.spendableCashMinor,
      potBalanceMinor: params.potBalanceMinor,
      billsReservedMinor: Math.max(0, params.billsReservedMinor),
      creditOwedMinor: Math.max(0, params.creditOwedMinor),
      setAsidesMinor: Math.max(0, params.setAsidesMinor),
    },
  };
}

export interface DailySpendSample {
  occurredOn: string;
  /** Signed spend in home currency minor units (positive = spending outflow). */
  spendHomeMinor: number;
}

/**
 * Computes usual daily spend = average daily expenses (expenses and Untracked
 * adjustments, not transfers) over the last 60 days of data.
 * Requires at least 7 days of history (`today - earliestDate + 1 >= 7`), else null.
 */
export function computeUsualDailySpend(params: {
  samples: readonly DailySpendSample[];
  earliestHistoryDate: string | null;
  todayIso: string;
}): number | null {
  if (!params.earliestHistoryDate) {
    return null;
  }

  const historyDays =
    diffCalendarDays(params.earliestHistoryDate, params.todayIso) + 1;
  if (historyDays < 7) {
    return null;
  }

  const effectiveDays = Math.min(60, historyDays);
  const windowStart = addCalendarDays(params.todayIso, -(effectiveDays - 1));

  let totalSpend = BigInt(0);
  for (const s of params.samples) {
    if (s.occurredOn < windowStart || s.occurredOn > params.todayIso) {
      continue;
    }
    totalSpend += BigInt(s.spendHomeMinor);
  }

  if (totalSpend <= BigInt(0)) {
    return 0;
  }

  return toSafeInteger(
    divideRoundHalfAwayFromZero(totalSpend, BigInt(effectiveDays)),
    "Usual daily spend",
  );
}

export interface LateSalaryState {
  isLate: boolean;
  daysLate: number;
  bridgeDays: number | null;
}

/**
 * When the salary item's next-due date has passed (`nextSalaryDate < todayIso`),
 * reports the late flag, how many days late, and bridge days =
 * `floor(safeToSpend / usualDailySpend)` (clamped at 0 when safeToSpend <= 0).
 */
export function computeLateSalaryState(params: {
  nextSalaryDate: string | null;
  todayIso: string;
  safeToSpendMinor: number;
  usualDailySpendMinor: number | null;
}): LateSalaryState {
  if (!params.nextSalaryDate || params.nextSalaryDate >= params.todayIso) {
    return { isLate: false, daysLate: 0, bridgeDays: null };
  }

  const daysLate = diffCalendarDays(params.nextSalaryDate, params.todayIso);

  let bridgeDays: number | null = null;
  if (
    params.usualDailySpendMinor !== null &&
    params.usualDailySpendMinor > 0
  ) {
    if (params.safeToSpendMinor <= 0) {
      bridgeDays = 0;
    } else {
      bridgeDays = toSafeInteger(
        BigInt(params.safeToSpendMinor) / BigInt(params.usualDailySpendMinor),
        "Bridge days",
      );
    }
  }

  return { isLate: true, daysLate, bridgeDays };
}

export interface PaydayComputation {
  sweepMinor: number;
  floorMinor: number;
  newPotBalanceMinor: number;
}

/**
 * Computes payday sweep + floor when salary is received:
 * - First period: no sweep (0).
 * - Later periods: positive leftover safe-to-spend sweeps into the pot;
 *   negative leftover comes out of the pot, never taking the pot below zero.
 * - Then the minimum monthly saving (floor) is added to the pot.
 */
export function computePaydaySweepAndFloor(params: {
  isFirstPeriod: boolean;
  preSalarySafeToSpendMinor: number;
  currentPotBalanceMinor: number;
  minimumMonthlySavingMinor: number;
}): PaydayComputation {
  const floorMinor = Math.max(0, params.minimumMonthlySavingMinor);
  let sweepMinor = 0;

  if (!params.isFirstPeriod) {
    if (params.preSalarySafeToSpendMinor >= 0) {
      sweepMinor = params.preSalarySafeToSpendMinor;
    } else {
      const availablePot = Math.max(0, params.currentPotBalanceMinor);
      const deduction = Math.min(-params.preSalarySafeToSpendMinor, availablePot);
      sweepMinor = deduction === 0 ? 0 : -deduction;
    }
  }

  const newPotBalanceMinor = toSafeInteger(
    BigInt(params.currentPotBalanceMinor) +
      BigInt(sweepMinor) +
      BigInt(floorMinor),
    "New pot balance",
  );

  return { sweepMinor, floorMinor, newPotBalanceMinor };
}

export type PotEntryKind = "floor" | "sweep" | "manual" | "withdraw";

export interface PotEntryInput {
  kind: PotEntryKind;
  amountMinor: number;
}

export interface GoalInput {
  name: string;
  targetAmountMinor: number;
  targetDate: string;
}

export interface GoalProjection {
  name: string;
  targetAmountMinor: number;
  targetDate: string;
  potBalanceMinor: number;
  remainingMinor: number;
  progressPercent: number;
  projectedFinishDate: string | null;
  status: "on_track" | "behind";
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
 * Computes pot balance, average monthly pot growth (falling back to the floor),
 * and goal projection.
 */
export function computePotAndGoalMetrics(params: {
  entries: readonly PotEntryInput[];
  periodCount: number;
  minimumMonthlySavingMinor: number;
  goal: GoalInput | null;
  todayIso: string;
}): {
  potBalanceMinor: number;
  averageMonthlyPotGrowthMinor: number;
  goalProjection: GoalProjection | null;
} {
  let potSum = BigInt(0);
  let contributionSum = BigInt(0);

  for (const entry of params.entries) {
    potSum += BigInt(entry.amountMinor);
    if (entry.kind !== "withdraw") {
      contributionSum += BigInt(entry.amountMinor);
    }
  }

  const potBalanceMinor = toSafeInteger(potSum, "Pot balance");
  const fallbackGrowth = Math.max(0, params.minimumMonthlySavingMinor);

  let averageMonthlyPotGrowthMinor = fallbackGrowth;
  if (params.periodCount > 0 && contributionSum > BigInt(0)) {
    averageMonthlyPotGrowthMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(contributionSum, BigInt(params.periodCount)),
      "Average monthly pot growth",
    );
  }

  if (!params.goal) {
    return {
      potBalanceMinor,
      averageMonthlyPotGrowthMinor,
      goalProjection: null,
    };
  }

  const target = BigInt(params.goal.targetAmountMinor);
  const effectivePot = potSum > BigInt(0) ? potSum : BigInt(0);
  const remaining = target > effectivePot ? target - effectivePot : BigInt(0);
  const remainingMinor = toSafeInteger(remaining, "Goal remaining");

  let progressPercent = 100;
  if (target > BigInt(0)) {
    const rawPct = toSafeInteger(
      divideRoundHalfAwayFromZero(effectivePot * BigInt(100), target),
      "Goal progress",
    );
    progressPercent = Math.max(0, Math.min(100, rawPct));
  }

  let projectedFinishDate: string | null = null;
  let status: "on_track" | "behind" = "behind";

  if (remaining === BigInt(0)) {
    projectedFinishDate = params.todayIso;
    status = "on_track";
  } else if (averageMonthlyPotGrowthMinor > 0) {
    const daysNeededBig = ceilDivBigInt(
      remaining * BigInt(30),
      BigInt(averageMonthlyPotGrowthMinor),
    );
    const maxDays = BigInt(365 * 100); // cap at 100 years
    if (daysNeededBig <= maxDays) {
      const candidate = addCalendarDays(params.todayIso, Number(daysNeededBig));
      projectedFinishDate = candidate;
      status = candidate <= params.goal.targetDate ? "on_track" : "behind";
    }
  }

  return {
    potBalanceMinor,
    averageMonthlyPotGrowthMinor,
    goalProjection: {
      name: params.goal.name,
      targetAmountMinor: params.goal.targetAmountMinor,
      targetDate: params.goal.targetDate,
      potBalanceMinor,
      remainingMinor,
      progressPercent,
      projectedFinishDate,
      status,
    },
  };
}

/**
 * Overspend cost in goal days: `ceil(overspend / (averageMonthlyPotGrowth / 30))`.
 * Returns null if not overspent or if average monthly pot growth <= 0.
 */
export function computeOverspendGoalDays(
  safeToSpendMinor: number,
  averageMonthlyPotGrowthMinor: number,
): number | null {
  if (safeToSpendMinor >= 0 || averageMonthlyPotGrowthMinor <= 0) {
    return null;
  }
  const overspend = BigInt(-safeToSpendMinor);
  const days = ceilDivBigInt(
    overspend * BigInt(30),
    BigInt(averageMonthlyPotGrowthMinor),
  );
  return toSafeInteger(days, "Overspend goal days");
}

export type AffordVerdict = "safe" | "tight" | "short";

export interface AffordCheckResult {
  verdict: AffordVerdict;
  projectedLowestMinor: number;
  afterPurchaseMinor: number;
  dailySpendUsedMinor: number;
}

/**
 * Afford check per spec:
 *   projectedLowest = safeToSpend - amount - dailySpend * daysLeft
 *   safe if projectedLowest >= 0; tight if safeToSpend - amount >= 0; else short.
 * When `usualDailySpendMinor` is unknown (null), uses `max(0, perDayMinor)`.
 */
export function computeAffordCheck(params: {
  amountMinor: number;
  safeToSpendMinor: number;
  perDayMinor: number;
  daysLeft: number;
  usualDailySpendMinor: number | null;
}): AffordCheckResult {
  const days = Math.max(1, params.daysLeft);
  const dailySpendUsedMinor =
    params.usualDailySpendMinor !== null
      ? Math.max(0, params.usualDailySpendMinor)
      : Math.max(0, params.perDayMinor);

  const afterPurchase =
    BigInt(params.safeToSpendMinor) - BigInt(params.amountMinor);
  const projectedLowest =
    afterPurchase - BigInt(dailySpendUsedMinor) * BigInt(days);

  let verdict: AffordVerdict;
  if (projectedLowest >= BigInt(0)) {
    verdict = "safe";
  } else if (afterPurchase >= BigInt(0)) {
    verdict = "tight";
  } else {
    verdict = "short";
  }

  return {
    verdict,
    projectedLowestMinor: toSafeInteger(projectedLowest, "Projected lowest"),
    afterPurchaseMinor: toSafeInteger(afterPurchase, "After purchase"),
    dailySpendUsedMinor,
  };
}

export interface CatchUpAccountInput {
  accountId: string;
  type: AccountType;
  calculatedBalanceMinor: number;
  enteredBalanceMinor: number;
}

export interface CatchUpNamedSpendInput {
  accountId: string;
  amountMinor: number;
  categoryId: string | null;
  note?: string | null;
}

export interface CatchUpAccountAdjustment {
  accountId: string;
  /** Non-zero adjustment amountMinor to record as an Untracked `adjustment` transaction. */
  adjustmentAmountMinor: number;
}

/**
 * Given calculated and entered balances per account (credit: amount owed) plus
 * optional named spends, produces the Untracked adjustments needed so every
 * account's balance matches `enteredBalanceMinor` after the named spends and
 * adjustments are applied.
 */
export function computeCatchUpAdjustments(
  accounts: readonly CatchUpAccountInput[],
  namedSpends: readonly CatchUpNamedSpendInput[],
): CatchUpAccountAdjustment[] {
  const spendsByAccount = new Map<string, bigint>();
  for (const spend of namedSpends) {
    if (spend.amountMinor <= 0) continue;
    spendsByAccount.set(
      spend.accountId,
      (spendsByAccount.get(spend.accountId) ?? BigInt(0)) +
        BigInt(spend.amountMinor),
    );
  }

  const adjustments: CatchUpAccountAdjustment[] = [];

  for (const acc of accounts) {
    const namedTotal = spendsByAccount.get(acc.accountId) ?? BigInt(0);
    // Applying named expense transactions shifts the balance:
    // - Non-credit: balance decreases by namedTotal; adjustment adds directly.
    // - Credit: owed balance increases by namedTotal; adjustment adds directly.
    const balanceAfterNamed =
      acc.type === "credit"
        ? BigInt(acc.calculatedBalanceMinor) + namedTotal
        : BigInt(acc.calculatedBalanceMinor) - namedTotal;

    const remainingGap = BigInt(acc.enteredBalanceMinor) - balanceAfterNamed;
    if (remainingGap !== BigInt(0)) {
      adjustments.push({
        accountId: acc.accountId,
        adjustmentAmountMinor: toSafeInteger(
          remainingGap,
          "Catch-up adjustment",
        ),
      });
    }
  }

  return adjustments;
}
