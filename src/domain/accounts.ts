import { toSafeInteger } from "./money";

export type AccountType = "cash" | "debit" | "credit" | "wallet";
export type CreditBillingMode = "statement" | "per_purchase";
export type TransactionType = "expense" | "income" | "transfer" | "adjustment";

export interface BalanceAccountInput {
  id: string;
  type: AccountType;
  openingBalanceMinor: number;
}

export interface BalanceTransactionInput {
  accountId: string;
  destinationAccountId: string | null;
  type: TransactionType;
  amountMinor: number;
  destinationAmountMinor: number | null;
}

/**
 * Default value for includeInSpendable: true only for home-currency cash/debit.
 */
export function defaultIncludeInSpendable(
  type: AccountType,
  currency: string,
  homeCurrency: string,
): boolean {
  return (type === "cash" || type === "debit") && currency === homeCurrency;
}

/**
 * Sums integer minor-unit amounts using exact BigInt arithmetic and checks
 * that the result fits in a JS safe integer.
 */
export function sumExactMinor(
  values: readonly number[],
  label = "Total amount",
): number {
  let total = BigInt(0);
  for (const val of values) {
    if (!Number.isSafeInteger(val)) {
      throw new RangeError(`${label} contains non-safe integer: ${val}`);
    }
    total += BigInt(val);
  }
  return toSafeInteger(total, label);
}

/**
 * Computes an account's current balance in integer minor units from its opening
 * balance and all transactions referencing it, using exact BigInt arithmetic.
 *
 * For non-credit accounts (cash, debit, wallet): positive = money held.
 * For credit accounts: positive = amount owed; negative = overpayment/credit.
 */
export function computeAccountBalanceMinor(
  account: BalanceAccountInput,
  transactions: readonly BalanceTransactionInput[],
): number {
  if (!Number.isSafeInteger(account.openingBalanceMinor)) {
    throw new RangeError("openingBalanceMinor must be a safe integer");
  }
  let balance = BigInt(account.openingBalanceMinor);
  const isCredit = account.type === "credit";

  for (const tx of transactions) {
    const isSource = tx.accountId === account.id;
    const isDestination = tx.destinationAccountId === account.id;

    if (!isSource && !isDestination) {
      continue;
    }

    const amt = BigInt(tx.amountMinor);
    const destAmt = BigInt(tx.destinationAmountMinor ?? tx.amountMinor);

    if (isCredit) {
      if (isSource) {
        if (tx.type === "expense" || tx.type === "transfer") {
          balance += amt;
        } else if (tx.type === "income") {
          balance -= amt;
        } else if (tx.type === "adjustment") {
          balance += amt;
        }
      }
      if (isDestination && tx.type === "transfer") {
        balance -= destAmt;
      }
    } else {
      if (isSource) {
        if (tx.type === "expense" || tx.type === "transfer") {
          balance -= amt;
        } else if (tx.type === "income") {
          balance += amt;
        } else if (tx.type === "adjustment") {
          balance += amt;
        }
      }
      if (isDestination && tx.type === "transfer") {
        balance += destAmt;
      }
    }
  }

  return toSafeInteger(balance, "Account balance");
}
