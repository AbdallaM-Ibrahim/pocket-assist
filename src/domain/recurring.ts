import {
  addCalendarDays,
  daysInMonth,
  diffCalendarDays,
  formatYmd,
  isBoundedIsoDate,
  MAX_BOUNDED_YEAR,
  MIN_BOUNDED_YEAR,
  wholeMonthsBetween,
} from "./dates";
import {
  divideRoundHalfAwayFromZero,
  parseDecimalToFraction,
  type RationalRate,
} from "./exchange";
import { getCurrencyFractionDigits, toSafeInteger } from "./money";

export type RecurringKind = "bill" | "subscription" | "income";
export type RecurringIntervalUnit = "month" | "year";

export interface RecurringSchedule {
  intervalUnit: RecurringIntervalUnit;
  intervalCount: number;
  anchorDay: number;
}

/**
 * Advances a recurring item's local due date (YYYY-MM-DD) by one interval
 * (every N months or every N years), anchoring to `anchorDay` (1..31) so that
 * clamping in short months (e.g. Jan 31 -> Feb 28) recovers back to day 31
 * in March, and leap-day yearly items (Feb 29 -> Feb 28 -> Feb 29) recover on
 * the next leap year.
 */
export function advanceDueDate(
  currentDueDate: string,
  schedule: RecurringSchedule,
): string {
  if (!isBoundedIsoDate(currentDueDate)) {
    throw new RangeError(`Invalid due date: ${currentDueDate}`);
  }
  if (!Number.isInteger(schedule.intervalCount) || schedule.intervalCount < 1) {
    throw new RangeError("intervalCount must be a positive integer");
  }
  if (
    !Number.isInteger(schedule.anchorDay) ||
    schedule.anchorDay < 1 ||
    schedule.anchorDay > 31
  ) {
    throw new RangeError("anchorDay must be an integer between 1 and 31");
  }

  const year = Number(currentDueDate.slice(0, 4));
  const month = Number(currentDueDate.slice(5, 7));

  let targetYear: number;
  let targetMonth: number;

  if (schedule.intervalUnit === "year") {
    targetYear = year + schedule.intervalCount;
    targetMonth = month;
  } else {
    const totalZeroBasedMonths = year * 12 + (month - 1) + schedule.intervalCount;
    targetYear = Math.floor(totalZeroBasedMonths / 12);
    targetMonth = (totalZeroBasedMonths % 12) + 1;
  }

  if (targetYear < MIN_BOUNDED_YEAR || targetYear > MAX_BOUNDED_YEAR) {
    throw new RangeError(
      `Next due date year ${targetYear} is outside ${MIN_BOUNDED_YEAR}-${MAX_BOUNDED_YEAR}`,
    );
  }

  const clampedDay = Math.min(
    schedule.anchorDay,
    daysInMonth(targetYear, targetMonth),
  );
  return formatYmd(targetYear, targetMonth, clampedDay);
}

/**
 * Computes the first due date on or after `todayIso` for a monthly item anchored
 * on `usualDay` (1..31), using `advanceDueDate` so dates past MAX_BOUNDED_YEAR
 * (2100) are rejected with RangeError.
 */
export function computeFirstDueDateForDay(
  todayIso: string,
  usualDay: number,
): string {
  if (!isBoundedIsoDate(todayIso)) {
    throw new RangeError(`Invalid date: ${todayIso}`);
  }
  if (!Number.isInteger(usualDay) || usualDay < 1 || usualDay > 31) {
    throw new RangeError("usualDay must be an integer between 1 and 31");
  }
  const year = Number(todayIso.slice(0, 4));
  const month = Number(todayIso.slice(5, 7));
  const todayDay = Number(todayIso.slice(8, 10));

  const thisMonthClamped = Math.min(usualDay, daysInMonth(year, month));
  const thisMonthDate = formatYmd(year, month, thisMonthClamped);
  if (thisMonthClamped >= todayDay) {
    return thisMonthDate;
  }
  return advanceDueDate(thisMonthDate, {
    intervalUnit: "month",
    intervalCount: 1,
    anchorDay: usualDay,
  });
}

export interface VariablePaymentSample {
  amountMinor: number;
  currency: string;
  originalAmountMinor?: number | null;
  originalCurrency?: string | null;
}

/**
 * Computes the expected amount for a variable bill as the exact rounded average
 * of up to the last 3 confirmed payments expressed in `itemCurrency`
 * (using `originalAmountMinor` when `originalCurrency === itemCurrency`, or
 * `amountMinor` when `originalCurrency` is absent and `currency === itemCurrency`).
 * Falls back to `fallbackAmountMinor` if no payments qualify.
 */
export function estimateVariableBillMinor(
  recentPayments: readonly VariablePaymentSample[],
  itemCurrency: string,
  fallbackAmountMinor: number,
): number {
  const qualifying: number[] = [];
  for (const sample of recentPayments) {
    if (qualifying.length >= 3) break;
    if (
      sample.originalAmountMinor !== null &&
      sample.originalAmountMinor !== undefined &&
      sample.originalCurrency === itemCurrency
    ) {
      qualifying.push(sample.originalAmountMinor);
    } else if (
      (sample.originalCurrency === null ||
        sample.originalCurrency === undefined) &&
      sample.currency === itemCurrency
    ) {
      qualifying.push(sample.amountMinor);
    }
  }

  if (qualifying.length === 0) {
    return fallbackAmountMinor;
  }

  let sum = BigInt(0);
  for (const value of qualifying) {
    sum += BigInt(value);
  }

  const avg = divideRoundHalfAwayFromZero(sum, BigInt(qualifying.length));
  return toSafeInteger(avg, "Variable bill estimate");
}

/**
 * Computes a subscription's monthly-equivalent cost in its own currency
 * (integer minor units, half-away-from-zero rounding).
 */
export function computeSubscriptionMonthlyEquivalentMinor(
  amountMinor: number,
  intervalUnit: RecurringIntervalUnit,
  intervalCount: number,
): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError("amountMinor must be a non-negative safe integer");
  }
  if (!Number.isInteger(intervalCount) || intervalCount < 1) {
    throw new RangeError("intervalCount must be a positive integer");
  }
  const totalMonths =
    intervalUnit === "year" ? intervalCount * 12 : intervalCount;
  const monthly = divideRoundHalfAwayFromZero(
    BigInt(amountMinor),
    BigInt(totalMonths),
  );
  return toSafeInteger(monthly, "Monthly equivalent");
}

export interface SubscriptionMetricsInput {
  amountMinor: number;
  currency: string;
  homeCurrency: string;
  intervalUnit: RecurringIntervalUnit;
  intervalCount: number;
  nextDueDate: string;
  lastPaidDate: string | null;
  createdOn: string;
  todayIso: string;
  rateToHome: RationalRate | string | null;
}

export interface SubscriptionMetrics {
  amountHomeMinor: number | null;
  monthlyEquivalentMinor: number;
  monthlyEquivalentHomeMinor: number | null;
  yearlyEquivalentHomeMinor: number | null;
  daysUntilRenewal: number;
  wholeMonthsElapsed: number;
  setAsideMinor: number;
  setAsideHomeMinor: number | null;
}

function pow10(exp: number): bigint {
  return BigInt(`1${"0".repeat(exp)}`);
}

/**
 * Computes subscription metrics: monthly equivalent, home-currency conversions,
 * renewal countdown, and accrued set-aside:
 * `setAside = price * min(elapsedMonths, intervalMonths) / intervalMonths`
 * rounded once, and home-currency equivalents computed from the unrounded
 * rational fraction then rounded once.
 */
export function computeSubscriptionMetrics(
  input: SubscriptionMetricsInput,
): SubscriptionMetrics {
  const totalMonths =
    input.intervalUnit === "year"
      ? input.intervalCount * 12
      : input.intervalCount;

  const monthlyEquivalentMinor = computeSubscriptionMonthlyEquivalentMinor(
    input.amountMinor,
    input.intervalUnit,
    input.intervalCount,
  );

  const daysUntilRenewal = diffCalendarDays(input.todayIso, input.nextDueDate);
  const anchorStart = input.lastPaidDate ?? input.createdOn;
  const wholeMonthsElapsed = wholeMonthsBetween(anchorStart, input.todayIso);
  const accruedMonths = Math.min(wholeMonthsElapsed, totalMonths);

  const setAsideMinor = toSafeInteger(
    divideRoundHalfAwayFromZero(
      BigInt(input.amountMinor) * BigInt(accruedMonths),
      BigInt(totalMonths),
    ),
    "Subscription set-aside",
  );

  let rationalRate: RationalRate | null = null;
  if (input.currency === input.homeCurrency) {
    rationalRate = { numerator: BigInt(1), denominator: BigInt(1) };
  } else if (input.rateToHome) {
    rationalRate =
      typeof input.rateToHome === "string"
        ? parseDecimalToFraction(input.rateToHome)
        : input.rateToHome;
  }

  let amountHomeMinor: number | null = null;
  let monthlyEquivalentHomeMinor: number | null = null;
  let yearlyEquivalentHomeMinor: number | null = null;
  let setAsideHomeMinor: number | null = null;

  if (rationalRate) {
    const fromDigits = getCurrencyFractionDigits(input.currency);
    const toDigits = getCurrencyFractionDigits(input.homeCurrency);
    const numScale = rationalRate.numerator * pow10(toDigits);
    const denScale = rationalRate.denominator * pow10(fromDigits);

    amountHomeMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(
        BigInt(input.amountMinor) * numScale,
        denScale,
      ),
      "Subscription home amount",
    );

    monthlyEquivalentHomeMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(
        BigInt(input.amountMinor) * numScale,
        BigInt(totalMonths) * denScale,
      ),
      "Subscription monthly equivalent home",
    );

    yearlyEquivalentHomeMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(
        BigInt(input.amountMinor) * BigInt(12) * numScale,
        BigInt(totalMonths) * denScale,
      ),
      "Subscription yearly equivalent home",
    );

    setAsideHomeMinor = toSafeInteger(
      divideRoundHalfAwayFromZero(
        BigInt(input.amountMinor) * BigInt(accruedMonths) * numScale,
        BigInt(totalMonths) * denScale,
      ),
      "Subscription set-aside home",
    );
  }

  return {
    amountHomeMinor,
    monthlyEquivalentMinor,
    monthlyEquivalentHomeMinor,
    yearlyEquivalentHomeMinor,
    daysUntilRenewal,
    wholeMonthsElapsed,
    setAsideMinor,
    setAsideHomeMinor,
  };
}

export interface SubscriptionBurnTotals {
  monthlyBurnHomeMinor: number;
  yearlyBurnHomeMinor: number;
  missingRateCurrencies: string[];
}

/**
 * Aggregates total monthly and yearly subscription burn in home currency across
 * active subscriptions using exact BigInt arithmetic.
 */
export function computeSubscriptionBurnTotals(
  subscriptions: readonly {
    active: boolean;
    currency: string;
    metrics: SubscriptionMetrics;
  }[],
): SubscriptionBurnTotals {
  let monthlySum = BigInt(0);
  let yearlySum = BigInt(0);
  const missing = new Set<string>();

  for (const sub of subscriptions) {
    if (!sub.active) continue;
    if (
      sub.metrics.monthlyEquivalentHomeMinor === null ||
      sub.metrics.yearlyEquivalentHomeMinor === null
    ) {
      missing.add(sub.currency);
      continue;
    }
    monthlySum += BigInt(sub.metrics.monthlyEquivalentHomeMinor);
    yearlySum += BigInt(sub.metrics.yearlyEquivalentHomeMinor);
  }

  return {
    monthlyBurnHomeMinor: toSafeInteger(monthlySum, "Monthly burn"),
    yearlyBurnHomeMinor: toSafeInteger(yearlySum, "Yearly burn"),
    missingRateCurrencies: Array.from(missing),
  };
}

/**
 * Computes how much still needs to be reserved / topped up for a bill paid from
 * a wallet account when both amounts are in the SAME currency:
 * `max(0, expectedInWalletMinor - walletBalanceMinor)`.
 * Returns null if `expectedInWalletMinor` is unknown (e.g. missing FX rate).
 */
export function computeBillReserveNetOfWallet(
  expectedInWalletMinor: number | null,
  walletBalanceMinor: number | null,
): number | null {
  if (expectedInWalletMinor === null) {
    return null;
  }
  if (walletBalanceMinor === null) {
    return Math.max(0, expectedInWalletMinor);
  }
  const effectiveWallet = walletBalanceMinor > 0 ? BigInt(walletBalanceMinor) : BigInt(0);
  const diff = BigInt(expectedInWalletMinor) - effectiveWallet;
  if (diff <= BigInt(0)) {
    return 0;
  }
  return toSafeInteger(diff, "Bill wallet top-up");
}

export interface WalletBillAllocationInput {
  id: string;
  nextDueDate: string;
  /** Expected bill amount expressed in the wallet's currency, or null if no FX rate exists. */
  expectedInWalletMinor: number | null;
}

export interface WalletBillAllocationResult {
  id: string;
  coveredByWalletMinor: number | null;
  topUpNeededMinor: number | null;
}

/**
 * Allocates a wallet's available balance once across all its bills in due-date
 * order (earliest `nextDueDate` first, then `id` asc). Bills without a known
 * wallet-currency amount get `null` (unknown) and do not consume the wallet.
 */
export function allocateWalletBalanceAcrossBills(
  walletBalanceMinor: number,
  bills: readonly WalletBillAllocationInput[],
): Map<string, WalletBillAllocationResult> {
  const sorted = [...bills].sort((a, b) => {
    if (a.nextDueDate !== b.nextDueDate) {
      return a.nextDueDate.localeCompare(b.nextDueDate);
    }
    return a.id.localeCompare(b.id);
  });

  const ZERO = BigInt(0);
  let remaining = walletBalanceMinor > 0 ? BigInt(walletBalanceMinor) : ZERO;
  const results = new Map<string, WalletBillAllocationResult>();

  for (const bill of sorted) {
    if (bill.expectedInWalletMinor === null) {
      results.set(bill.id, {
        id: bill.id,
        coveredByWalletMinor: null,
        topUpNeededMinor: null,
      });
      continue;
    }

    const needed =
      bill.expectedInWalletMinor > 0
        ? BigInt(bill.expectedInWalletMinor)
        : ZERO;
    const covered = needed < remaining ? needed : remaining;
    remaining -= covered;
    const topUp = needed - covered;

    results.set(bill.id, {
      id: bill.id,
      coveredByWalletMinor: toSafeInteger(covered, "Wallet covered amount"),
      topUpNeededMinor: toSafeInteger(topUp, "Wallet top-up needed"),
    });
  }

  return results;
}

export type UpcomingItemKind =
  | "bill"
  | "subscription"
  | "income"
  | "credit_statement"
  | "credit_purchase"
  | "certificate_expiry";

/**
 * A salary-flagged expected income starts a period and cannot be skipped.
 * Other expected income items, bills, and subscriptions can be skipped.
 */
export function canSkipRecurringItem(item: {
  kind: RecurringKind;
  startsPeriod: boolean;
}): boolean {
  return !(item.kind === "income" && item.startsPeriod);
}

export interface UpcomingItem {
  id: string;
  kind: UpcomingItemKind;
  title: string;
  date: string;
  amountMinor: number | null;
  currency: string | null;
  homeAmountMinor: number | null;
  overdue: boolean;
  recurringItemId: string | null;
  accountId: string | null;
  defaultAccountId: string | null;
  categoryId: string | null;
  isVariable: boolean;
  startsPeriod: boolean;
}

export interface UpcomingRecurringSource {
  id: string;
  kind: RecurringKind;
  name: string;
  nextDueDate: string;
  expectedAmountMinor: number;
  currency: string;
  homeAmountMinor: number | null;
  defaultAccountId: string | null;
  categoryId: string | null;
  isVariable: boolean;
  startsPeriod?: boolean;
  active: boolean;
}

export interface UpcomingCreditStatementSource {
  accountId: string;
  accountName: string;
  currency: string;
  statementDueDate: string;
  statementDueMinor: number;
  homeAmountMinor: number | null;
}

export interface UpcomingCreditPurchaseSource {
  accountId: string;
  accountName: string;
  currency: string;
  transactionId: string | null;
  dueDate: string;
  remainingAmountMinor: number;
  homeAmountMinor: number | null;
}

export interface UpcomingCertificateSource {
  accountId: string;
  accountName: string;
  certificateEndDate: string;
}

/**
 * Merges bills, subscriptions, expected income, credit statement dues,
 * per-purchase credit dues, and certificate end dates into one sorted list
 * for the window `[.. todayIso + windowDays]` (always including overdue items).
 * Sorted with overdue items first, then by date ascending, then deterministically.
 */
export function buildUpcomingItems(params: {
  todayIso: string;
  windowDays: number;
  recurring: readonly UpcomingRecurringSource[];
  creditStatements: readonly UpcomingCreditStatementSource[];
  creditPurchases: readonly UpcomingCreditPurchaseSource[];
  certificates: readonly UpcomingCertificateSource[];
}): UpcomingItem[] {
  const cutoffDate = addCalendarDays(params.todayIso, params.windowDays);
  const items: UpcomingItem[] = [];

  for (const r of params.recurring) {
    if (!r.active) continue;
    if (r.nextDueDate > cutoffDate) continue;
    items.push({
      id: `recurring:${r.id}:${r.nextDueDate}`,
      kind: r.kind,
      title: r.name,
      date: r.nextDueDate,
      amountMinor: r.expectedAmountMinor,
      currency: r.currency,
      homeAmountMinor: r.homeAmountMinor,
      overdue: r.nextDueDate < params.todayIso,
      recurringItemId: r.id,
      accountId: null,
      defaultAccountId: r.defaultAccountId,
      categoryId: r.categoryId,
      isVariable: r.isVariable,
      startsPeriod: Boolean(r.startsPeriod),
    });
  }

  for (const stmt of params.creditStatements) {
    if (stmt.statementDueMinor <= 0) continue;
    if (stmt.statementDueDate > cutoffDate) continue;
    items.push({
      id: `credit_statement:${stmt.accountId}:${stmt.statementDueDate}`,
      kind: "credit_statement",
      title: stmt.accountName,
      date: stmt.statementDueDate,
      amountMinor: stmt.statementDueMinor,
      currency: stmt.currency,
      homeAmountMinor: stmt.homeAmountMinor,
      overdue: stmt.statementDueDate < params.todayIso,
      recurringItemId: null,
      accountId: stmt.accountId,
      defaultAccountId: null,
      categoryId: null,
      isVariable: false,
      startsPeriod: false,
    });
  }

  for (const purchase of params.creditPurchases) {
    if (purchase.remainingAmountMinor <= 0) continue;
    if (purchase.dueDate > cutoffDate) continue;
    items.push({
      id: `credit_purchase:${purchase.accountId}:${purchase.transactionId ?? "opening"}:${purchase.dueDate}`,
      kind: "credit_purchase",
      title: purchase.accountName,
      date: purchase.dueDate,
      amountMinor: purchase.remainingAmountMinor,
      currency: purchase.currency,
      homeAmountMinor: purchase.homeAmountMinor,
      overdue: purchase.dueDate < params.todayIso,
      recurringItemId: null,
      accountId: purchase.accountId,
      defaultAccountId: null,
      categoryId: null,
      isVariable: false,
      startsPeriod: false,
    });
  }

  for (const cert of params.certificates) {
    if (cert.certificateEndDate > cutoffDate) continue;
    items.push({
      id: `certificate:${cert.accountId}:${cert.certificateEndDate}`,
      kind: "certificate_expiry",
      title: cert.accountName,
      date: cert.certificateEndDate,
      amountMinor: null,
      currency: null,
      homeAmountMinor: null,
      overdue: cert.certificateEndDate < params.todayIso,
      recurringItemId: null,
      accountId: cert.accountId,
      defaultAccountId: null,
      categoryId: null,
      isVariable: false,
      startsPeriod: false,
    });
  }

  items.sort((a, b) => {
    if (a.overdue !== b.overdue) {
      return a.overdue ? -1 : 1;
    }
    if (a.date !== b.date) {
      return a.date.localeCompare(b.date);
    }
    if (a.kind !== b.kind) {
      return a.kind.localeCompare(b.kind);
    }
    if (a.title !== b.title) {
      return a.title.localeCompare(b.title);
    }
    return a.id.localeCompare(b.id);
  });

  return items;
}
