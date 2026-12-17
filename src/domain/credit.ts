import {
  computeAccountBalanceMinor,
  type BalanceTransactionInput,
  type CreditBillingMode,
} from "./accounts";
import { addCalendarDays, daysInMonth, formatYmd } from "./dates";
import {
  divideRoundHalfAwayFromZero,
  isValidPositiveDecimal,
  MAX_PERCENTAGE_VALUE,
} from "./exchange";
import { toSafeInteger } from "./money";

export { addCalendarDays };

export interface CreditAccountInput {
  id: string;
  openingBalanceMinor: number;
  createdOn: string;
  creditBillingMode: CreditBillingMode;
  creditLimitMinor: number | null;
  creditDueDay: number | null;
  creditDueAfterDays: number | null;
  certificateAmountMinor: number | null;
  certificatePercentage: string | null;
}

export interface CreditTransactionInput extends BalanceTransactionInput {
  id: string;
  occurredOn: string;
  occurredAt: Date | string;
}

export interface StatementCreditSummary {
  mode: "statement";
  effectiveLimitMinor: number | null;
  totalOwedMinor: number;
  /** The oldest unpaid closed statement's own remaining amount. */
  statementDueMinor: number;
  /** The oldest unpaid closed statement's own due date. */
  statementDueDate: string | null;
  /** Sum of all closed unpaid statements. */
  totalUnpaidStatementsMinor: number;
  /** True if any closed unpaid statement has a due date before `today`. */
  hasOverdueStatement: boolean;
  currentCycleUnsettledMinor: number;
  remainingLimitMinor: number | null;
}

export interface OpenPurchaseItem {
  transactionId: string | null;
  occurredDate: string | null;
  dueDate: string;
  originalAmountMinor: number;
  remainingAmountMinor: number;
}

export interface PerPurchaseCreditSummary {
  mode: "per_purchase";
  effectiveLimitMinor: number | null;
  totalOwedMinor: number;
  openPurchases: OpenPurchaseItem[];
  nextDueDate: string | null;
  nextDueAmountMinor: number;
  remainingLimitMinor: number | null;
}

export type CreditSummary = StatementCreditSummary | PerPurchaseCreditSummary;

/**
 * Derives the effective credit limit in minor units.
 * When both certificateAmountMinor and certificatePercentage are set,
 * limit = certificateAmountMinor * (certificatePercentage / 100) using exact
 * BigInt arithmetic with half-away-from-zero rounding and safe-integer bounds.
 */
export function deriveCreditLimitMinor(params: {
  creditLimitMinor: number | null;
  certificateAmountMinor: number | null;
  certificatePercentage: string | null;
}): number | null {
  const { creditLimitMinor, certificateAmountMinor, certificatePercentage } =
    params;

  if (
    certificateAmountMinor !== null &&
    certificatePercentage !== null &&
    isValidPositiveDecimal(certificatePercentage, {
      maxValue: MAX_PERCENTAGE_VALUE,
    })
  ) {
    if (!Number.isSafeInteger(certificateAmountMinor) || certificateAmountMinor < 0) {
      throw new RangeError("certificateAmountMinor must be a non-negative safe integer");
    }
    const trimmed = certificatePercentage.trim();
    const dotIndex = trimmed.indexOf(".");
    const intPart = dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex);
    const fracPart = dotIndex === -1 ? "" : trimmed.slice(dotIndex + 1);
    const pctNum = BigInt(`${intPart}${fracPart}`);
    const pctDen = BigInt(`100${"0".repeat(fracPart.length)}`);
    const derived = divideRoundHalfAwayFromZero(
      BigInt(certificateAmountMinor) * pctNum,
      pctDen,
    );
    return toSafeInteger(derived, "Derived credit limit");
  }

  return creditLimitMinor;
}

/**
 * Computes the due date in the calendar month following `statementMonth` (YYYY-MM),
 * clamping `dueDay` to the last day of that month (e.g. 31 -> 28/29 in Feb, 30 in Apr).
 */
export function computeStatementDueDate(
  statementMonth: string,
  dueDay: number,
): string {
  const [yStr, mStr] = statementMonth.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const clampedDay = Math.min(
    Math.max(1, dueDay),
    daysInMonth(nextYear, nextMonth),
  );
  return formatYmd(nextYear, nextMonth, clampedDay);
}

/**
 * Calculates statement-mode credit card figures for a given `todayIso` local date (YYYY-MM-DD).
 * - Purchases in a calendar month form one statement due on `dueDay` of the next month.
 * - Opening debt (> 0) is anchored to the account's creation month (`account.createdOn`),
 *   so it never rolls forward each month.
 * - Payments (transfers into the card + refunds/income) settle the oldest statement first.
 * - Returns the oldest unpaid statement's own amount + due date, plus total of all closed
 *   unpaid statements and whether any closed unpaid statement is overdue.
 */
export function computeStatementCreditSummary(
  account: CreditAccountInput,
  transactions: readonly CreditTransactionInput[],
  todayIso: string,
): StatementCreditSummary {
  const currentMonth = todayIso.slice(0, 7);
  const createdMonth = account.createdOn.slice(0, 7);
  const dueDay = account.creditDueDay ?? 25;
  const effectiveLimitMinor = deriveCreditLimitMinor(account);

  const relevant = transactions.filter(
    (tx) => tx.accountId === account.id || tx.destinationAccountId === account.id,
  );
  const totalOwedMinor = computeAccountBalanceMinor(
    {
      id: account.id,
      type: "credit",
      openingBalanceMinor: account.openingBalanceMinor,
    },
    relevant,
  );

  // Group charges by statement month (YYYY-MM) using exact BigInt sums.
  const ZERO = BigInt(0);
  const chargesByMonth = new Map<string, bigint>();
  let totalPaymentsMinor = ZERO;

  if (account.openingBalanceMinor > 0) {
    chargesByMonth.set(
      createdMonth,
      (chargesByMonth.get(createdMonth) ?? ZERO) +
        BigInt(account.openingBalanceMinor),
    );
  } else if (account.openingBalanceMinor < 0) {
    totalPaymentsMinor += BigInt(-account.openingBalanceMinor);
  }

  for (const tx of relevant) {
    const isSource = tx.accountId === account.id;
    const isDestination = tx.destinationAccountId === account.id;
    const txMonth = tx.occurredOn.slice(0, 7);

    if (isSource) {
      if (tx.type === "expense" || tx.type === "transfer") {
        chargesByMonth.set(
          txMonth,
          (chargesByMonth.get(txMonth) ?? ZERO) + BigInt(tx.amountMinor),
        );
      } else if (tx.type === "income") {
        totalPaymentsMinor += BigInt(tx.amountMinor);
      } else if (tx.type === "adjustment") {
        if (tx.amountMinor > 0) {
          chargesByMonth.set(
            txMonth,
            (chargesByMonth.get(txMonth) ?? ZERO) + BigInt(tx.amountMinor),
          );
        } else if (tx.amountMinor < 0) {
          totalPaymentsMinor += BigInt(-tx.amountMinor);
        }
      }
    }
    if (isDestination && tx.type === "transfer") {
      totalPaymentsMinor += BigInt(tx.destinationAmountMinor ?? tx.amountMinor);
    }
  }

  const sortedMonths = Array.from(chargesByMonth.keys()).sort();
  let remainingPayment = totalPaymentsMinor;

  let oldestStatementDueMinor = ZERO;
  let oldestStatementDueDate: string | null = null;
  let totalUnpaidStatementsMinor = ZERO;
  let hasOverdueStatement = false;
  let currentCycleUnsettledMinor = ZERO;

  for (const month of sortedMonths) {
    let amount = chargesByMonth.get(month) ?? ZERO;
    if (remainingPayment > ZERO) {
      const applied = amount < remainingPayment ? amount : remainingPayment;
      amount -= applied;
      remainingPayment -= applied;
    }

    if (amount <= ZERO) {
      continue;
    }

    if (month < currentMonth) {
      const monthDueDate = computeStatementDueDate(month, dueDay);
      totalUnpaidStatementsMinor += amount;
      if (monthDueDate < todayIso) {
        hasOverdueStatement = true;
      }
      if (oldestStatementDueDate === null) {
        oldestStatementDueDate = monthDueDate;
        oldestStatementDueMinor = amount;
      }
    } else {
      currentCycleUnsettledMinor += amount;
    }
  }

  const remainingLimitMinor =
    effectiveLimitMinor !== null
      ? toSafeInteger(
          BigInt(effectiveLimitMinor) - BigInt(totalOwedMinor),
          "Remaining credit limit",
        )
      : null;

  return {
    mode: "statement",
    effectiveLimitMinor,
    totalOwedMinor,
    statementDueMinor: toSafeInteger(
      oldestStatementDueMinor,
      "Statement due amount",
    ),
    statementDueDate: oldestStatementDueDate,
    totalUnpaidStatementsMinor: toSafeInteger(
      totalUnpaidStatementsMinor,
      "Total unpaid statements",
    ),
    hasOverdueStatement,
    currentCycleUnsettledMinor: toSafeInteger(
      currentCycleUnsettledMinor,
      "Current cycle unsettled",
    ),
    remainingLimitMinor,
  };
}

/**
 * Calculates per-purchase-mode credit figures for a given `todayIso` local date.
 * Each purchase is due N days after `occurredOn`; opening debt is anchored to
 * `account.createdOn`; payments settle the oldest purchase first (FIFO).
 */
export function computePerPurchaseCreditSummary(
  account: CreditAccountInput,
  transactions: readonly CreditTransactionInput[],
  todayIso: string,
): PerPurchaseCreditSummary {
  const dueAfterDays = account.creditDueAfterDays ?? 30;
  const effectiveLimitMinor = deriveCreditLimitMinor(account);

  const relevant = transactions.filter(
    (tx) => tx.accountId === account.id || tx.destinationAccountId === account.id,
  );
  const totalOwedMinor = computeAccountBalanceMinor(
    {
      id: account.id,
      type: "credit",
      openingBalanceMinor: account.openingBalanceMinor,
    },
    relevant,
  );

  interface ChargeEntry {
    transactionId: string | null;
    occurredDate: string | null;
    sortKey: string;
    dueDate: string;
    originalAmountMinor: bigint;
  }

  const ZERO = BigInt(0);
  const charges: ChargeEntry[] = [];
  let totalPaymentsMinor = ZERO;

  if (account.openingBalanceMinor > 0) {
    charges.push({
      transactionId: null,
      occurredDate: account.createdOn,
      sortKey: `${account.createdOn}_0000`,
      dueDate: addCalendarDays(account.createdOn, dueAfterDays),
      originalAmountMinor: BigInt(account.openingBalanceMinor),
    });
  } else if (account.openingBalanceMinor < 0) {
    totalPaymentsMinor += BigInt(-account.openingBalanceMinor);
  }

  for (const tx of relevant) {
    const isSource = tx.accountId === account.id;
    const isDestination = tx.destinationAccountId === account.id;
    const occurredDate = tx.occurredOn;
    const timestampKey =
      tx.occurredAt instanceof Date
        ? tx.occurredAt.toISOString()
        : new Date(tx.occurredAt).toISOString();

    if (isSource) {
      if (tx.type === "expense" || tx.type === "transfer") {
        charges.push({
          transactionId: tx.id,
          occurredDate,
          sortKey: `${occurredDate}_${timestampKey}_${tx.id}`,
          dueDate: addCalendarDays(occurredDate, dueAfterDays),
          originalAmountMinor: BigInt(tx.amountMinor),
        });
      } else if (tx.type === "income") {
        totalPaymentsMinor += BigInt(tx.amountMinor);
      } else if (tx.type === "adjustment") {
        if (tx.amountMinor > 0) {
          charges.push({
            transactionId: tx.id,
            occurredDate,
            sortKey: `${occurredDate}_${timestampKey}_${tx.id}`,
            dueDate: addCalendarDays(occurredDate, dueAfterDays),
            originalAmountMinor: BigInt(tx.amountMinor),
          });
        } else if (tx.amountMinor < 0) {
          totalPaymentsMinor += BigInt(-tx.amountMinor);
        }
      }
    }
    if (isDestination && tx.type === "transfer") {
      totalPaymentsMinor += BigInt(tx.destinationAmountMinor ?? tx.amountMinor);
    }
  }

  charges.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  let remainingPayment = totalPaymentsMinor;
  const openPurchases: OpenPurchaseItem[] = [];

  for (const charge of charges) {
    let remaining = charge.originalAmountMinor;
    if (remainingPayment > ZERO) {
      const applied = remaining < remainingPayment ? remaining : remainingPayment;
      remaining -= applied;
      remainingPayment -= applied;
    }
    if (remaining > ZERO) {
      openPurchases.push({
        transactionId: charge.transactionId,
        occurredDate: charge.occurredDate,
        dueDate: charge.dueDate,
        originalAmountMinor: toSafeInteger(
          charge.originalAmountMinor,
          "Purchase original amount",
        ),
        remainingAmountMinor: toSafeInteger(
          remaining,
          "Purchase remaining amount",
        ),
      });
    }
  }

  openPurchases.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const nextDueDate = openPurchases[0]?.dueDate ?? null;
  let nextDueSum = ZERO;
  if (nextDueDate) {
    for (const item of openPurchases) {
      if (item.dueDate === nextDueDate) {
        nextDueSum += BigInt(item.remainingAmountMinor);
      }
    }
  }

  const remainingLimitMinor =
    effectiveLimitMinor !== null
      ? toSafeInteger(
          BigInt(effectiveLimitMinor) - BigInt(totalOwedMinor),
          "Remaining credit limit",
        )
      : null;

  // Keep todayIso used for parity/validation
  void todayIso;

  return {
    mode: "per_purchase",
    effectiveLimitMinor,
    totalOwedMinor,
    openPurchases,
    nextDueDate,
    nextDueAmountMinor: toSafeInteger(nextDueSum, "Next due amount"),
    remainingLimitMinor,
  };
}

export function computeCreditSummary(
  account: CreditAccountInput,
  transactions: readonly CreditTransactionInput[],
  todayIso: string,
): CreditSummary {
  if (account.creditBillingMode === "per_purchase") {
    return computePerPurchaseCreditSummary(account, transactions, todayIso);
  }
  return computeStatementCreditSummary(account, transactions, todayIso);
}
