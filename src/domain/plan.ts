import type { AccountType } from "./accounts";
import {
  addCalendarDays,
  daysInMonth,
  diffCalendarDays,
  formatYmd,
} from "./dates";
import {
  convertMinorUnitsRational,
  divideRoundHalfAwayFromZero,
  resolveCurrencyPairRate,
  type RateQuote,
} from "./exchange";
import { MAX_AMOUNT_MINOR, toSafeInteger } from "./money";
import {
  allocateWalletBalanceAcrossBills,
  computeSubscriptionMetrics,
  type RecurringIntervalUnit,
  type RecurringKind,
  type RecurringSchedule,
} from "./recurring";

export interface SafeToSpendBreakdown {
  spendableCashMinor: number;
  potBalanceMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
}

export interface SafeToSpendResult {
  safeToSpendMinor: number;
  /** Per-day allowance in home currency, or null when no salary item is set. */
  perDayMinor: number | null;
  /**
   * Raw calendar days from today until next expected salary:
   * positive = future, 0 = salary expected today, negative = late, null = no salary set.
   */
  daysUntilSalary: number | null;
  breakdown: SafeToSpendBreakdown;
}

export interface PlanAccountInput {
  id: string;
  type: AccountType;
  currency: string;
  archived: boolean;
  includeInSpendable: boolean;
  balanceMinor: number;
  customRateToHome: string | null;
}

export interface PlanRecurringInput {
  id: string;
  kind: RecurringKind;
  active: boolean;
  startsPeriod: boolean;
  currency: string;
  expectedAmountMinor: number;
  intervalUnit: RecurringIntervalUnit;
  intervalCount: number;
  anchorDay: number;
  nextDueDate: string;
  lastPaidDate: string | null;
  createdOn: string;
  defaultAccountId: string | null;
}

export interface AssembledSafeToSpendInputs {
  spendableCashMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  salaryItemId: string | null;
  nextSalaryDate: string | null;
  incomplete: boolean;
  missingRatePairs: string[];
  missingRateCurrencies: string[];
}

/**
 * Computes the exact number of recurring occurrences strictly before
 * `cutoffExclusive` arithmetically, with no silent cap (N8).
 */
export function countBillOccurrencesBefore(
  nextDueDate: string,
  cutoffExclusive: string,
  schedule: RecurringSchedule,
): number {
  if (nextDueDate >= cutoffExclusive) {
    return 0;
  }
  const stepMonths =
    schedule.intervalUnit === "year"
      ? schedule.intervalCount * 12
      : schedule.intervalCount;
  if (!Number.isInteger(stepMonths) || stepMonths < 1) {
    return 1;
  }

  const startYear = Number(nextDueDate.slice(0, 4));
  const startMonth = Number(nextDueDate.slice(5, 7));
  const cutYear = Number(cutoffExclusive.slice(0, 4));
  const cutMonth = Number(cutoffExclusive.slice(5, 7));

  const startYm = startYear * 12 + (startMonth - 1);
  const cutYm = cutYear * 12 + (cutMonth - 1);
  const diffMonths = cutYm - startYm;
  if (diffMonths < 0) {
    return 0;
  }

  const kMax = Math.floor(diffMonths / stepMonths);
  if (kMax === 0) {
    return 1;
  }

  const targetYm = startYm + kMax * stepMonths;
  const targetYear = Math.floor(targetYm / 12);
  const targetMonth = (targetYm % 12) + 1;
  const clampedDay = Math.min(
    schedule.anchorDay,
    daysInMonth(targetYear, targetMonth),
  );
  const dateAtKMax = formatYmd(targetYear, targetMonth, clampedDay);
  return dateAtKMax < cutoffExclusive ? kMax + 1 : kMax;
}

function getOccurrenceDateAtStep(
  nextDueDate: string,
  stepIndex: number,
  schedule: RecurringSchedule,
): string {
  if (stepIndex === 0) return nextDueDate;
  const stepMonths =
    schedule.intervalUnit === "year"
      ? schedule.intervalCount * 12
      : schedule.intervalCount;
  const startYear = Number(nextDueDate.slice(0, 4));
  const startMonth = Number(nextDueDate.slice(5, 7));
  const targetYm = startYear * 12 + (startMonth - 1) + stepIndex * stepMonths;
  const targetYear = Math.floor(targetYm / 12);
  const targetMonth = (targetYm % 12) + 1;
  const clampedDay = Math.min(
    schedule.anchorDay,
    daysInMonth(targetYear, targetMonth),
  );
  return formatYmd(targetYear, targetMonth, clampedDay);
}

/**
 * Pure domain assembly of Safe-to-Spend inputs from plain account, recurring,
 * and daily rate data (N4, N5, N10):
 * - Spendable cash: active non-credit accounts with `includeInSpendable`.
 * - Credit owed: active credit accounts (statement or per-purchase) with balance > 0.
 * - Horizon: strictly before `nextSalaryDate` when in the future; `<= todayIso` when
 *   salary is today or late; next 30 days (`<= todayIso + 30`) when no salary is set.
 * - Bills: reserves every unpaid occurrence in the horizon. If a bill's default
 *   account is an active non-spendable wallet, allocates the wallet balance once
 *   across all its unpaid occurrences in due-date order and reserves only the net
 *   top-up needed. If the wallet is itself spendable, reserves the full bill
 *   (no double-counting).
 * - Subscriptions: reserves accrued set-aside, or the full renewal price (whichever
 *   is larger, counted once) when the renewal falls before the next expected salary.
 * - Missing rates: records every missing pair `"FROM->TO"` and flags `incomplete`.
 */
export function assembleSafeToSpendInputs(params: {
  homeCurrency: string;
  todayIso: string;
  accounts: readonly PlanAccountInput[];
  recurringItems: readonly PlanRecurringInput[];
  dailyRates: readonly RateQuote[];
  nextSalaryDateOverride?: string | null;
}): AssembledSafeToSpendInputs {
  const { homeCurrency, todayIso, accounts, recurringItems, dailyRates } =
    params;

  const missingPairs = new Set<string>();
  const missingCurrencies = new Set<string>();
  const recordMissingPair = (from: string, to: string) => {
    missingPairs.add(`${from}->${to}`);
    if (from !== homeCurrency) missingCurrencies.add(from);
    if (to !== homeCurrency) missingCurrencies.add(to);
  };

  const accountById = new Map<string, PlanAccountInput>();
  for (const acc of accounts) {
    accountById.set(acc.id, acc);
  }

  let spendableCash = BigInt(0);
  let creditOwed = BigInt(0);

  for (const acc of accounts) {
    if (acc.archived) continue;
    if (acc.type === "credit") {
      if (acc.balanceMinor <= 0) continue;
      const rate = resolveCurrencyPairRate({
        fromCurrency: acc.currency,
        toCurrency: homeCurrency,
        homeCurrency,
        fromAccount: acc,
        dailyRates,
      });
      if (!rate) {
        recordMissingPair(acc.currency, homeCurrency);
      } else {
        const homeMinor = convertMinorUnitsRational(
          acc.balanceMinor,
          acc.currency,
          homeCurrency,
          rate.rate,
        );
        if (homeMinor > 0) {
          creditOwed += BigInt(homeMinor);
        }
      }
    } else if (acc.includeInSpendable) {
      const rate = resolveCurrencyPairRate({
        fromCurrency: acc.currency,
        toCurrency: homeCurrency,
        homeCurrency,
        fromAccount: acc,
        dailyRates,
      });
      if (!rate) {
        recordMissingPair(acc.currency, homeCurrency);
      } else {
        const homeMinor = convertMinorUnitsRational(
          acc.balanceMinor,
          acc.currency,
          homeCurrency,
          rate.rate,
        );
        spendableCash += BigInt(homeMinor);
      }
    }
  }

  const salaryItem =
    recurringItems.find(
      (r) => r.kind === "income" && r.active && r.startsPeriod,
    ) ?? null;

  const effectiveSalaryDate =
    params.nextSalaryDateOverride !== undefined
      ? params.nextSalaryDateOverride
      : (salaryItem?.nextDueDate ?? null);

  // Horizon cutoff (exclusive):
  // - Future salary date: strictly before next salary date
  // - Salary today or late: through today (overdue + due today)
  // - No salary item: overdue + next 30 days
  const billsCutoffExclusive =
    effectiveSalaryDate !== null
      ? effectiveSalaryDate > todayIso
        ? effectiveSalaryDate
        : addCalendarDays(todayIso, 1)
      : addCalendarDays(todayIso, 31);

  let billsReserved = BigInt(0);
  let setAsides = BigInt(0);

  // Collect occurrences for bills paid from non-spendable active wallets so each
  // wallet's balance is allocated once across all its due occurrences in order.
  const walletOccurrencesByWalletId = new Map<
    string,
    { id: string; nextDueDate: string; expectedInWalletMinor: number | null }[]
  >();

  for (const item of recurringItems) {
    if (!item.active) continue;

    const linkedAccount = item.defaultAccountId
      ? (accountById.get(item.defaultAccountId) ?? null)
      : null;

    if (item.kind === "bill") {
      // N8: Compute exact occurrence count strictly before billsCutoffExclusive arithmetically.
      const schedule: RecurringSchedule = {
        intervalUnit: item.intervalUnit,
        intervalCount: item.intervalCount,
        anchorDay: item.anchorDay,
      };
      const occurrenceCount = countBillOccurrencesBefore(
        item.nextDueDate,
        billsCutoffExclusive,
        schedule,
      );

      if (occurrenceCount === 0) continue;

      const usesNonSpendableWallet =
        linkedAccount !== null &&
        !linkedAccount.archived &&
        linkedAccount.type === "wallet" &&
        !linkedAccount.includeInSpendable;

      if (usesNonSpendableWallet && linkedAccount) {
        let expectedInWalletMinor: number | null = null;
        if (item.currency === linkedAccount.currency) {
          expectedInWalletMinor = item.expectedAmountMinor;
        } else {
          const toWalletRate = resolveCurrencyPairRate({
            fromCurrency: item.currency,
            toCurrency: linkedAccount.currency,
            homeCurrency,
            toAccount: linkedAccount,
            dailyRates,
          });
          if (toWalletRate) {
            expectedInWalletMinor = convertMinorUnitsRational(
              item.expectedAmountMinor,
              item.currency,
              linkedAccount.currency,
              toWalletRate.rate,
            );
          } else {
            recordMissingPair(item.currency, linkedAccount.currency);
          }
        }

        const list = walletOccurrencesByWalletId.get(linkedAccount.id) ?? [];
        for (let i = 0; i < occurrenceCount; i++) {
          list.push({
            id: `${item.id}#${i}`,
            nextDueDate: getOccurrenceDateAtStep(item.nextDueDate, i, schedule),
            expectedInWalletMinor,
          });
        }
        walletOccurrencesByWalletId.set(linkedAccount.id, list);
      } else {
        // Regular account, no account, archived wallet, or spendable wallet:
        // reserve the full bill amount in home currency for every occurrence.
        const rateToHome = resolveCurrencyPairRate({
          fromCurrency: item.currency,
          toCurrency: homeCurrency,
          homeCurrency,
          fromAccount: linkedAccount,
          dailyRates,
        });
        if (!rateToHome) {
          recordMissingPair(item.currency, homeCurrency);
        } else {
          const singleHomeMinor = Math.max(
            0,
            convertMinorUnitsRational(
              item.expectedAmountMinor,
              item.currency,
              homeCurrency,
              rateToHome.rate,
            ),
          );
          billsReserved +=
            BigInt(singleHomeMinor) * BigInt(occurrenceCount);
        }
      }
    } else if (item.kind === "subscription") {
      const rateToHome = resolveCurrencyPairRate({
        fromCurrency: item.currency,
        toCurrency: homeCurrency,
        homeCurrency,
        fromAccount: linkedAccount,
        dailyRates,
      });
      if (!rateToHome) {
        recordMissingPair(item.currency, homeCurrency);
        continue;
      }

      const metrics = computeSubscriptionMetrics({
        amountMinor: item.expectedAmountMinor,
        currency: item.currency,
        homeCurrency,
        intervalUnit: item.intervalUnit,
        intervalCount: item.intervalCount,
        nextDueDate: item.nextDueDate,
        lastPaidDate: item.lastPaidDate,
        createdOn: item.createdOn,
        todayIso,
        rateToHome: rateToHome.rate,
      });

      if (
        metrics.setAsideHomeMinor === null ||
        metrics.amountHomeMinor === null
      ) {
        recordMissingPair(item.currency, homeCurrency);
        continue;
      }

      // If renewal falls before the next expected salary, reserve the full renewal
      // (the larger of accrued set-aside and full price, counted once).
      const reservedForSub =
        item.nextDueDate < billsCutoffExclusive
          ? Math.max(metrics.setAsideHomeMinor, metrics.amountHomeMinor)
          : metrics.setAsideHomeMinor;
      setAsides += BigInt(Math.max(0, reservedForSub));
    }
  }

  // Allocate each non-spendable wallet's balance across its due occurrences.
  for (const [walletId, occurrences] of walletOccurrencesByWalletId.entries()) {
    const walletAcc = accountById.get(walletId);
    if (!walletAcc) continue;

    const allocations = allocateWalletBalanceAcrossBills(
      walletAcc.balanceMinor,
      occurrences,
    );

    const walletToHomeRate =
      walletAcc.currency === homeCurrency
        ? {
            rate: { numerator: BigInt(1), denominator: BigInt(1) },
            decimalRate: "1",
            source: "same" as const,
          }
        : resolveCurrencyPairRate({
            fromCurrency: walletAcc.currency,
            toCurrency: homeCurrency,
            homeCurrency,
            fromAccount: walletAcc,
            dailyRates,
          });

    for (const alloc of allocations.values()) {
      if (alloc.topUpNeededMinor === null) {
        continue; // Missing bill->wallet pair already recorded above
      }
      if (alloc.topUpNeededMinor <= 0) {
        continue;
      }
      if (!walletToHomeRate) {
        recordMissingPair(walletAcc.currency, homeCurrency);
        continue;
      }
      const topUpHome = convertMinorUnitsRational(
        alloc.topUpNeededMinor,
        walletAcc.currency,
        homeCurrency,
        walletToHomeRate.rate,
      );
      billsReserved += BigInt(Math.max(0, topUpHome));
    }
  }

  const sortedMissingPairs = Array.from(missingPairs).sort();
  const sortedMissingCurrencies = Array.from(missingCurrencies).sort();

  return {
    spendableCashMinor: toSafeInteger(spendableCash, "Spendable cash"),
    billsReservedMinor: toSafeInteger(billsReserved, "Bills reserved"),
    creditOwedMinor: toSafeInteger(creditOwed, "Credit owed"),
    setAsidesMinor: toSafeInteger(setAsides, "Subscription set-asides"),
    salaryItemId: salaryItem?.id ?? null,
    nextSalaryDate: effectiveSalaryDate,
    incomplete: sortedMissingPairs.length > 0,
    missingRatePairs: sortedMissingPairs,
    missingRateCurrencies: sortedMissingCurrencies,
  };
}

/**
 * Pure per-day allowance calculation (E1):
 * Never returns a per-day figure when there are zero or fewer days left
 * (`daysLeft === null || daysLeft <= 0`).
 */
export function computePerDayAllowance(
  safeToSpendMinor: number,
  daysLeft: number | null,
): number | null {
  if (daysLeft === null || daysLeft <= 0) {
    return null;
  }
  return toSafeInteger(
    divideRoundHalfAwayFromZero(BigInt(safeToSpendMinor), BigInt(daysLeft)),
    "Per-day allowance",
  );
}

/**
 * Core Safe-to-Spend formula (all values in home currency minor units):
 *   safeToSpend = spendableCash - potBalance - billsReserved - creditOwed - setAsides
 *   daysUntilSalary = calendar days until next salary (0 on salary day, negative if late, null if no salary)
 *   perDay = safeToSpend / daysUntilSalary when daysUntilSalary > 0, else null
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

  const daysUntilSalary =
    params.nextSalaryDate !== null
      ? diffCalendarDays(params.todayIso, params.nextSalaryDate)
      : null;

  const perDayMinor = computePerDayAllowance(safeToSpendMinor, daysUntilSalary);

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
  /** Signed spend in home currency minor units, or null when exchange rate is missing. */
  spendHomeMinor: number | null;
  /** Missing pair string `"FROM->TO"` when `spendHomeMinor` is null. */
  missingRatePair?: string | null;
}

export interface UsualDailySpendResult {
  usualDailySpendMinor: number | null;
  incomplete: boolean;
  missingRatePairs: string[];
}

/**
 * Computes usual daily spend = average daily expenses (expenses and Untracked
 * adjustments, not transfers) over the last 60 days of data.
 * Requires at least 7 days of history (`today - earliestDate + 1 >= 7`), else null.
 * N2: If any sample in the window has a missing exchange rate, marks incomplete
 * and returns `usualDailySpendMinor: null` instead of counting it as zero.
 */
export function computeUsualDailySpendDetailed(params: {
  samples: readonly DailySpendSample[];
  earliestHistoryDate: string | null;
  todayIso: string;
}): UsualDailySpendResult {
  if (!params.earliestHistoryDate) {
    return { usualDailySpendMinor: null, incomplete: false, missingRatePairs: [] };
  }

  const historyDays =
    diffCalendarDays(params.earliestHistoryDate, params.todayIso) + 1;
  if (historyDays < 7) {
    return { usualDailySpendMinor: null, incomplete: false, missingRatePairs: [] };
  }

  const effectiveDays = Math.min(60, historyDays);
  const windowStart = addCalendarDays(params.todayIso, -(effectiveDays - 1));

  let totalSpend = BigInt(0);
  const missingPairs = new Set<string>();
  let incomplete = false;

  for (const s of params.samples) {
    if (s.occurredOn < windowStart || s.occurredOn > params.todayIso) {
      continue;
    }
    if (s.spendHomeMinor === null) {
      incomplete = true;
      if (s.missingRatePair) {
        missingPairs.add(s.missingRatePair);
      }
      continue;
    }
    totalSpend += BigInt(s.spendHomeMinor);
  }

  if (incomplete) {
    return {
      usualDailySpendMinor: null,
      incomplete: true,
      missingRatePairs: Array.from(missingPairs).sort(),
    };
  }

  if (totalSpend <= BigInt(0)) {
    return { usualDailySpendMinor: 0, incomplete: false, missingRatePairs: [] };
  }

  return {
    usualDailySpendMinor: toSafeInteger(
      divideRoundHalfAwayFromZero(totalSpend, BigInt(effectiveDays)),
      "Usual daily spend",
    ),
    incomplete: false,
    missingRatePairs: [],
  };
}

export function computeUsualDailySpend(params: {
  samples: readonly DailySpendSample[];
  earliestHistoryDate: string | null;
  todayIso: string;
}): number | null {
  return computeUsualDailySpendDetailed(params).usualDailySpendMinor;
}

export interface LateSalaryState {
  isLate: boolean;
  daysLate: number;
  bridgeDays: number | null;
}

/**
 * When the salary item's next-due date is today or has passed
 * (`nextSalaryDate <= todayIso`), computes bridge days =
 * `floor(safeToSpend / usualDailySpend)` (clamped at 0 when safeToSpend <= 0)
 * when a usual daily spend exists. `isLate` is true when strictly past due.
 */
export function computeLateSalaryState(params: {
  nextSalaryDate: string | null;
  todayIso: string;
  safeToSpendMinor: number;
  usualDailySpendMinor: number | null;
}): LateSalaryState {
  if (!params.nextSalaryDate || params.nextSalaryDate > params.todayIso) {
    return { isLate: false, daysLate: 0, bridgeDays: null };
  }

  const daysLate = diffCalendarDays(params.nextSalaryDate, params.todayIso);
  const isLate = daysLate > 0;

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

  return { isLate, daysLate, bridgeDays };
}

export interface PaydayComputation {
  sweepMinor: number;
  floorMinor: number;
  newPotBalanceMinor: number;
}

/**
 * Computes payday sweep + floor when salary is received:
 * - First period (or when incomplete rates): no sweep (0).
 * - Later periods: positive leftover safe-to-spend sweeps into the pot (capped at
 *   MAX_AMOUNT_MINOR); negative leftover comes out of the pot (capped at pot balance
 *   and MAX_AMOUNT_MINOR), never taking the pot below zero.
 * - Then the minimum monthly saving (floor) is added to the pot.
 */
export function computePaydaySweepAndFloor(params: {
  isFirstPeriod: boolean;
  preSalarySafeToSpendMinor: number;
  currentPotBalanceMinor: number;
  minimumMonthlySavingMinor: number;
  skipSweep?: boolean;
}): PaydayComputation {
  const floorMinor = Math.max(0, params.minimumMonthlySavingMinor);
  let sweepMinor = 0;

  if (!params.isFirstPeriod && !params.skipSweep) {
    if (params.preSalarySafeToSpendMinor >= 0) {
      sweepMinor = Math.min(params.preSalarySafeToSpendMinor, MAX_AMOUNT_MINOR);
    } else {
      const availablePot = Math.max(0, params.currentPotBalanceMinor);
      const deduction = Math.min(
        -params.preSalarySafeToSpendMinor,
        availablePot,
        MAX_AMOUNT_MINOR,
      );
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

/**
 * Computes "Spendable before this salary" for the payday receipt (E3):
 *   spendableBefore = preSpendableCash - prePotBalance - sweepMinor
 * So that on the receipt:
 *   spendableBefore + salary - bills - credit - setAsides - saving === safeToSpendAfter
 */
export function computePaydaySpendableBeforeMinor(params: {
  preSpendableCashMinor: number;
  prePotBalanceMinor: number;
  sweepMinor: number;
}): number {
  return toSafeInteger(
    BigInt(params.preSpendableCashMinor) -
      BigInt(params.prePotBalanceMinor) -
      BigInt(params.sweepMinor),
    "Spendable before salary",
  );
}

/**
 * Computes the salary's contribution in home currency as the exact change in
 * converted spendable cash (post − pre), so FX rounding cannot make the receipt
 * lines differ from the total by a minor unit.
 */
export function computePaydaySalaryContributionMinor(params: {
  preSpendableCashMinor: number;
  postSpendableCashMinor: number;
}): number {
  return toSafeInteger(
    BigInt(params.postSpendableCashMinor) -
      BigInt(params.preSpendableCashMinor),
    "Payday salary contribution",
  );
}

/**
 * Computes the payday receipt final safe-to-spend total from its displayed lines.
 */
export function computePaydayReceiptSafeToSpend(params: {
  spendableBeforeMinor: number;
  salaryAmountHomeMinor: number;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  savingMinor: number;
}): number {
  return toSafeInteger(
    BigInt(params.spendableBeforeMinor) +
      BigInt(params.salaryAmountHomeMinor) -
      BigInt(params.billsReservedMinor) -
      BigInt(params.creditOwedMinor) -
      BigInt(params.setAsidesMinor) -
      BigInt(params.savingMinor),
    "Payday receipt safe to spend",
  );
}

export interface PaydayReceiptSnapshotInput {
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
}

export interface PaydayReceipt {
  spendableBeforeMinor: number | null;
  salaryAmountHomeMinor: number;
  salaryOriginalAmountMinor: number | null;
  salaryOriginalCurrency: string | null;
  billsReservedMinor: number;
  creditOwedMinor: number;
  setAsidesMinor: number;
  savingMinor: number;
  sweptMinor: number;
  safeToSpendAfterMinor: number;
  safeToSpendAfterIncomplete: boolean;
}

/**
 * Builds the payday receipt lines solely from a stored snapshot:
 * - Never mixes in live salary edits.
 * - For legacy snapshots stored before `spendableBeforeMinor` existed:
 *   derives `spendableBeforeMinor` from the stored totals when the snapshot is
 *   complete, and omits it (`null`) when incomplete.
 */
export function buildPaydayReceipt(
  snapshot: PaydayReceiptSnapshotInput,
): PaydayReceipt {
  let spendableBeforeMinor = snapshot.spendableBeforeMinor;
  if (spendableBeforeMinor === null && !snapshot.safeToSpendAfterIncomplete) {
    spendableBeforeMinor = toSafeInteger(
      BigInt(snapshot.safeToSpendAfterMinor) -
        BigInt(snapshot.salaryAmountHomeMinor) +
        BigInt(snapshot.billsReservedMinor) +
        BigInt(snapshot.creditOwedMinor) +
        BigInt(snapshot.setAsidesMinor) +
        BigInt(snapshot.savingMinor),
      "Derived spendable before salary",
    );
  }

  return {
    spendableBeforeMinor,
    salaryAmountHomeMinor: snapshot.salaryAmountHomeMinor,
    salaryOriginalAmountMinor: snapshot.salaryOriginalAmountMinor ?? null,
    salaryOriginalCurrency: snapshot.salaryOriginalCurrency ?? null,
    billsReservedMinor: snapshot.billsReservedMinor,
    creditOwedMinor: snapshot.creditOwedMinor,
    setAsidesMinor: snapshot.setAsidesMinor,
    savingMinor: snapshot.savingMinor,
    sweptMinor: snapshot.sweptMinor,
    safeToSpendAfterMinor: snapshot.safeToSpendAfterMinor,
    safeToSpendAfterIncomplete: snapshot.safeToSpendAfterIncomplete,
  };
}

export type PotEntryKind = "floor" | "sweep" | "manual" | "withdraw" | "invest";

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
  investedTotalMinor: number;
  progressMinor: number;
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
 * Computes pot balance, invested total, average monthly net pot growth, and
 * goal projection:
 * - `potBalanceMinor` = sum of all pot entries (floor, sweep, manual, withdraw, invest).
 * - `investedTotalMinor` = sum of `-amountMinor` for `invest` entries (cost basis).
 * - Goal progress = `potBalanceMinor + investedTotalMinor` (withdraw reduces it; invest does not).
 * - Average monthly growth is net of withdrawals (and NOT reduced by `invest` entries).
 *   The configured floor is used only before any period exists (`periodCount === 0`).
 *   With zero or negative growth, `projectedFinishDate` is null and status is `"behind"`.
 */
export function computePotAndGoalMetrics(params: {
  entries: readonly PotEntryInput[];
  periodCount: number;
  minimumMonthlySavingMinor: number;
  goal: GoalInput | null;
  todayIso: string;
}): {
  potBalanceMinor: number;
  investedTotalMinor: number;
  averageMonthlyPotGrowthMinor: number;
  goalProjection: GoalProjection | null;
} {
  let potSum = BigInt(0);
  let investedSum = BigInt(0);
  let netGrowthSum = BigInt(0);

  for (const entry of params.entries) {
    const amt = BigInt(entry.amountMinor);
    potSum += amt;
    if (entry.kind === "invest") {
      investedSum += -amt;
    } else {
      netGrowthSum += amt;
    }
  }

  const potBalanceMinor = toSafeInteger(potSum, "Pot balance");
  const investedTotalMinor = toSafeInteger(investedSum, "Invested total");
  const progressSum = potSum + investedSum;
  const progressMinor = toSafeInteger(progressSum, "Goal progress");

  let averageMonthlyPotGrowthMinor: number;
  if (params.periodCount === 0) {
    averageMonthlyPotGrowthMinor = Math.max(0, params.minimumMonthlySavingMinor);
  } else {
    averageMonthlyPotGrowthMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(netGrowthSum, BigInt(params.periodCount)),
      "Average monthly pot growth",
    );
  }

  if (!params.goal) {
    return {
      potBalanceMinor,
      investedTotalMinor,
      averageMonthlyPotGrowthMinor,
      goalProjection: null,
    };
  }

  const target = BigInt(params.goal.targetAmountMinor);
  const effectiveProgress = progressSum > BigInt(0) ? progressSum : BigInt(0);
  const remaining =
    target > effectiveProgress ? target - effectiveProgress : BigInt(0);
  const remainingMinor = toSafeInteger(remaining, "Goal remaining");

  let progressPercent = 100;
  if (target > BigInt(0)) {
    const rawPct = toSafeInteger(
      divideRoundHalfAwayFromZero(effectiveProgress * BigInt(100), target),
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
    investedTotalMinor,
    averageMonthlyPotGrowthMinor,
    goalProjection: {
      name: params.goal.name,
      targetAmountMinor: params.goal.targetAmountMinor,
      targetDate: params.goal.targetDate,
      potBalanceMinor,
      investedTotalMinor,
      progressMinor,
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
  safeToSpendMinor: number;
  purchaseMinor: number;
  daysLeft: number;
  dailySpendUsedMinor: number;
  usedDailyAllowanceFallback: boolean;
  usualSpendingUntilSalaryMinor: number;
  projectedLowestMinor: number;
  afterPurchaseMinor: number;
}

/**
 * Afford check per spec:
 *   usualSpendingUntilSalary = dailySpend * daysLeft
 *   projectedLowest = safeToSpend - amount - usualSpendingUntilSalary
 *   safe if projectedLowest >= 0; tight if safeToSpend - amount >= 0; else short.
 * `daysLeft` is clamped at >= 0 so on salary day (daysLeft = 0) the horizon is 0 days.
 * When `usualDailySpendMinor` is unknown (null), uses `max(0, perDayMinor ?? 0)`.
 */
export function computeAffordCheck(params: {
  amountMinor: number;
  safeToSpendMinor: number;
  perDayMinor: number | null;
  daysLeft: number;
  usualDailySpendMinor: number | null;
}): AffordCheckResult {
  const days = Math.max(0, params.daysLeft);
  const dailySpendUsedMinor =
    params.usualDailySpendMinor !== null
      ? Math.max(0, params.usualDailySpendMinor)
      : Math.max(0, params.perDayMinor ?? 0);

  const usualSpendingUntilSalary =
    BigInt(dailySpendUsedMinor) * BigInt(days);
  const afterPurchase =
    BigInt(params.safeToSpendMinor) - BigInt(params.amountMinor);
  const projectedLowest = afterPurchase - usualSpendingUntilSalary;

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
    safeToSpendMinor: params.safeToSpendMinor,
    purchaseMinor: params.amountMinor,
    daysLeft: days,
    dailySpendUsedMinor,
    usedDailyAllowanceFallback: params.usualDailySpendMinor === null,
    usualSpendingUntilSalaryMinor: toSafeInteger(
      usualSpendingUntilSalary,
      "Usual spending until salary",
    ),
    projectedLowestMinor: toSafeInteger(projectedLowest, "Projected lowest"),
    afterPurchaseMinor: toSafeInteger(afterPurchase, "After purchase"),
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
 * Returns the spending gap (as a non-negative BigInt) for an account during catch-up:
 * - Non-credit: max(0, calculated - entered) (balance went down = spending)
 * - Credit: max(0, entered - calculated) (owed went up = spending)
 */
export function computeCatchUpSpendingGap(
  type: AccountType,
  calculatedBalanceMinor: number,
  enteredBalanceMinor: number,
): bigint {
  const diff =
    type === "credit"
      ? BigInt(enteredBalanceMinor) - BigInt(calculatedBalanceMinor)
      : BigInt(calculatedBalanceMinor) - BigInt(enteredBalanceMinor);
  return diff > BigInt(0) ? diff : BigInt(0);
}

/**
 * Validates that named spends belong to accounts in `accounts` and that the
 * sum of named spends per account does not exceed that account's spending gap.
 */
export function validateCatchUpNamedSpends(
  accounts: readonly CatchUpAccountInput[],
  namedSpends: readonly CatchUpNamedSpendInput[],
):
  | { ok: true }
  | {
      ok: false;
      code: "SPEND_ACCOUNT_NOT_IN_LIST" | "NAMED_SPEND_EXCEEDS_GAP";
      accountId: string;
    } {
  const accountMap = new Map(accounts.map((a) => [a.accountId, a]));
  const spendsByAccount = new Map<string, bigint>();

  for (const spend of namedSpends) {
    if (spend.amountMinor <= 0) continue;
    if (!accountMap.has(spend.accountId)) {
      return {
        ok: false,
        code: "SPEND_ACCOUNT_NOT_IN_LIST",
        accountId: spend.accountId,
      };
    }
    spendsByAccount.set(
      spend.accountId,
      (spendsByAccount.get(spend.accountId) ?? BigInt(0)) +
        BigInt(spend.amountMinor),
    );
  }

  for (const [accountId, namedTotal] of spendsByAccount.entries()) {
    const acc = accountMap.get(accountId)!;
    const gap = computeCatchUpSpendingGap(
      acc.type,
      acc.calculatedBalanceMinor,
      acc.enteredBalanceMinor,
    );
    if (namedTotal > gap) {
      return {
        ok: false,
        code: "NAMED_SPEND_EXCEEDS_GAP",
        accountId,
      };
    }
  }

  return { ok: true };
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
