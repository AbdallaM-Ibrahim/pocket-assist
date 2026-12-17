import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  defaultIncludeInSpendable,
  type AccountType,
  type CreditBillingMode,
} from "@/domain/accounts";
import { computeCreditSummary, deriveCreditLimitMinor, type CreditSummary } from "@/domain/credit";
import {
  getTodayInTimeZone,
  toLocalIsoDateInTimeZone,
} from "@/domain/dates";
import {
  convertMinorUnits,
  resolveEffectiveRate,
  type EffectiveRateResult,
} from "@/domain/exchange";
import { MAX_AMOUNT_MINOR, toSafeInteger } from "@/domain/money";
import { db } from "./db";
import {
  financialAccount,
  recurringItem,
  transaction,
  type FinancialAccountRow,
} from "./db/schema";
import { getRatesToHome } from "./rates";
import { lockUserSettingsTx, type DbOrTx } from "./users";

export interface AccountWithComputed extends FinancialAccountRow {
  balanceMinor: number;
  balanceHomeMinor: number | null;
  effectiveRate: EffectiveRateResult | null;
  creditSummary: CreditSummary | null;
}

export interface AccountOption {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  archived: boolean;
  customRateToHome: string | null;
  includeInSpendable: boolean;
}

export interface CreateAccountInput {
  name: string;
  type: AccountType;
  currency: string;
  openingBalanceMinor?: number;
  includeInSpendable?: boolean;
  customRateToHome?: string | null;
  sortOrder?: number;
  creditBillingMode?: CreditBillingMode | null;
  creditLimitMinor?: number | null;
  creditDueDay?: number | null;
  creditDueAfterDays?: number | null;
  certificateAmountMinor?: number | null;
  certificatePercentage?: string | null;
  certificateEndDate?: string | null;
}

export interface UpdateAccountInput {
  name?: string;
  type?: AccountType;
  currency?: string;
  openingBalanceMinor?: number;
  includeInSpendable?: boolean;
  customRateToHome?: string | null;
  archived?: boolean;
  sortOrder?: number;
  creditBillingMode?: CreditBillingMode | null;
  creditLimitMinor?: number | null;
  creditDueDay?: number | null;
  creditDueAfterDays?: number | null;
  certificateAmountMinor?: number | null;
  certificatePercentage?: string | null;
  certificateEndDate?: string | null;
}

interface SqlDeltaRow {
  account_id: string;
  non_credit_delta: string;
  credit_delta: string;
}

/**
 * Computes per-account transaction deltas in one grouped SQL aggregate using
 * PostgreSQL `numeric` precision, excluding soft-deleted transactions.
 */
export async function getAccountDeltasSql(
  userId: string,
  accountIds?: readonly string[],
  conn: DbOrTx = db,
): Promise<Map<string, { nonCredit: bigint; credit: bigint }>> {
  const result = await conn.execute(sql`
    SELECT
      account_id,
      COALESCE(SUM(non_credit_delta), 0)::text AS non_credit_delta,
      COALESCE(SUM(credit_delta), 0)::text AS credit_delta
    FROM (
      SELECT
        account_id,
        CASE
          WHEN type IN ('income', 'adjustment') THEN amount_minor::numeric
          WHEN type IN ('expense', 'transfer') THEN -amount_minor::numeric
          ELSE 0::numeric
        END AS non_credit_delta,
        CASE
          WHEN type IN ('expense', 'transfer', 'adjustment') THEN amount_minor::numeric
          WHEN type = 'income' THEN -amount_minor::numeric
          ELSE 0::numeric
        END AS credit_delta
      FROM transactions
      WHERE user_id = ${userId} AND deleted_at IS NULL
      UNION ALL
      SELECT
        destination_account_id AS account_id,
        COALESCE(destination_amount_minor, amount_minor)::numeric AS non_credit_delta,
        -COALESCE(destination_amount_minor, amount_minor)::numeric AS credit_delta
      FROM transactions
      WHERE user_id = ${userId}
        AND deleted_at IS NULL
        AND type = 'transfer'
        AND destination_account_id IS NOT NULL
    ) AS deltas
    GROUP BY account_id
  `);

  const allowedSet = accountIds ? new Set(accountIds) : null;
  const map = new Map<string, { nonCredit: bigint; credit: bigint }>();
  const rows = result.rows as unknown as SqlDeltaRow[];
  for (const row of rows) {
    if (allowedSet && !allowedSet.has(row.account_id)) {
      continue;
    }
    map.set(row.account_id, {
      nonCredit: BigInt(row.non_credit_delta),
      credit: BigInt(row.credit_delta),
    });
  }
  return map;
}

function computeSqlBalanceMinor(
  acc: Pick<FinancialAccountRow, "id" | "type" | "openingBalanceMinor">,
  deltas: Map<string, { nonCredit: bigint; credit: bigint }>,
): number {
  const delta = deltas.get(acc.id);
  const txDelta = delta
    ? acc.type === "credit"
      ? delta.credit
      : delta.nonCredit
    : BigInt(0);
  return toSafeInteger(
    BigInt(acc.openingBalanceMinor) + txDelta,
    "Account balance",
  );
}

/**
 * Lightweight account-options query for dropdown selectors (Quick Entry,
 * Activity, Plan) without loading transaction aggregates or exchange rates.
 */
export async function listAccountOptions(
  userId: string,
  options?: { includeArchived?: boolean; conn?: DbOrTx },
): Promise<AccountOption[]> {
  const includeArchived = options?.includeArchived ?? false;
  const conn = options?.conn ?? db;
  return conn
    .select({
      id: financialAccount.id,
      name: financialAccount.name,
      type: financialAccount.type,
      currency: financialAccount.currency,
      archived: financialAccount.archived,
      customRateToHome: financialAccount.customRateToHome,
      includeInSpendable: financialAccount.includeInSpendable,
    })
    .from(financialAccount)
    .where(
      includeArchived
        ? eq(financialAccount.userId, userId)
        : and(
            eq(financialAccount.userId, userId),
            eq(financialAccount.archived, false),
          ),
    )
    .orderBy(asc(financialAccount.sortOrder), asc(financialAccount.createdAt));
}

export async function listAccountsWithBalances(
  userId: string,
  homeCurrency: string,
  options?: {
    includeArchived?: boolean;
    timeZone?: string | null;
    activeCurrencies?: readonly string[];
    conn?: DbOrTx;
    cacheOnlyRates?: boolean;
    now?: Date;
  },
): Promise<{
  accounts: AccountWithComputed[];
  totalNetHomeMinor: number;
  missingRateCurrencies: string[];
}> {
  const includeArchived = options?.includeArchived ?? false;
  const conn = options?.conn ?? db;
  const cacheOnlyRates = options?.cacheOnlyRates ?? false;
  const activeCurrencySet = options?.activeCurrencies
    ? new Set(options.activeCurrencies)
    : null;

  const accountRows = await conn
    .select()
    .from(financialAccount)
    .where(
      includeArchived
        ? eq(financialAccount.userId, userId)
        : and(
            eq(financialAccount.userId, userId),
            eq(financialAccount.archived, false),
          ),
    )
    .orderBy(asc(financialAccount.sortOrder), asc(financialAccount.createdAt));

  if (accountRows.length === 0) {
    return { accounts: [], totalNetHomeMinor: 0, missingRateCurrencies: [] };
  }

  // Only fetch daily rates for foreign-currency accounts WITHOUT a custom rate
  // (and restricted to active currencies when provided).
  const currenciesNeedingDailyRate = accountRows
    .filter(
      (a) =>
        a.currency !== homeCurrency &&
        !a.customRateToHome &&
        (!activeCurrencySet || activeCurrencySet.has(a.currency)),
    )
    .map((a) => a.currency);

  const creditAccountIds = accountRows
    .filter((a) => a.type === "credit")
    .map((a) => a.id);

  const [deltasMap, creditTxRows, ratesMap] = await Promise.all([
    getAccountDeltasSql(
      userId,
      accountRows.map((a) => a.id),
      conn,
    ),
    creditAccountIds.length > 0
      ? conn
          .select({
            id: transaction.id,
            accountId: transaction.accountId,
            destinationAccountId: transaction.destinationAccountId,
            type: transaction.type,
            amountMinor: transaction.amountMinor,
            destinationAmountMinor: transaction.destinationAmountMinor,
            occurredOn: transaction.occurredOn,
            occurredAt: transaction.occurredAt,
          })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              or(
                inArray(transaction.accountId, creditAccountIds),
                inArray(transaction.destinationAccountId, creditAccountIds),
              ),
            ),
          )
      : Promise.resolve([]),
    getRatesToHome(homeCurrency, currenciesNeedingDailyRate, {
      conn,
      cacheOnly: cacheOnlyRates,
    }),
  ]);

  const todayIso = getTodayInTimeZone(options?.timeZone, options?.now);
  let totalNetHome = BigInt(0);
  const missingRateSet = new Set<string>();

  const accounts: AccountWithComputed[] = accountRows.map((acc) => {
    const balanceMinor = computeSqlBalanceMinor(acc, deltasMap);
    const daily = !acc.customRateToHome ? ratesMap.get(acc.currency) : undefined;
    const effectiveRate = resolveEffectiveRate({
      currency: acc.currency,
      homeCurrency,
      customRateToHome: acc.customRateToHome,
      dailyRate: daily ? { rate: daily.rate, date: daily.date } : null,
    });

    const balanceHomeMinor = effectiveRate
      ? convertMinorUnits(
          balanceMinor,
          acc.currency,
          homeCurrency,
          effectiveRate.rate,
        )
      : null;

    if (!acc.archived) {
      if (balanceHomeMinor !== null) {
        totalNetHome +=
          acc.type === "credit"
            ? -BigInt(balanceHomeMinor)
            : BigInt(balanceHomeMinor);
      } else {
        missingRateSet.add(acc.currency);
      }
    }

    const creditSummary =
      acc.type === "credit"
        ? computeCreditSummary(
            {
              id: acc.id,
              openingBalanceMinor: acc.openingBalanceMinor,
              createdOn: toLocalIsoDateInTimeZone(
                acc.createdAt,
                options?.timeZone,
              ),
              creditBillingMode: acc.creditBillingMode ?? "statement",
              creditLimitMinor: acc.creditLimitMinor,
              creditDueDay: acc.creditDueDay,
              creditDueAfterDays: acc.creditDueAfterDays,
              certificateAmountMinor: acc.certificateAmountMinor,
              certificatePercentage: acc.certificatePercentage,
            },
            creditTxRows,
            todayIso,
          )
        : null;

    return {
      ...acc,
      balanceMinor,
      balanceHomeMinor,
      effectiveRate,
      creditSummary,
    };
  });

  return {
    accounts,
    totalNetHomeMinor: toSafeInteger(totalNetHome, "Total net balance"),
    missingRateCurrencies: Array.from(missingRateSet),
  };
}

export async function getAccountWithBalance(
  userId: string,
  accountId: string,
  homeCurrency: string,
  options?: {
    timeZone?: string | null;
    activeCurrencies?: readonly string[];
    now?: Date;
  },
): Promise<AccountWithComputed | null> {
  const [acc] = await db
    .select()
    .from(financialAccount)
    .where(
      and(
        eq(financialAccount.userId, userId),
        eq(financialAccount.id, accountId),
      ),
    )
    .limit(1);

  if (!acc) {
    return null;
  }

  const activeCurrencySet = options?.activeCurrencies
    ? new Set(options.activeCurrencies)
    : null;
  const needsDaily =
    acc.currency !== homeCurrency &&
    !acc.customRateToHome &&
    (!activeCurrencySet || activeCurrencySet.has(acc.currency));

  const [deltasMap, creditTxRows, ratesMap] = await Promise.all([
    getAccountDeltasSql(userId, [acc.id]),
    acc.type === "credit"
      ? db
          .select({
            id: transaction.id,
            accountId: transaction.accountId,
            destinationAccountId: transaction.destinationAccountId,
            type: transaction.type,
            amountMinor: transaction.amountMinor,
            destinationAmountMinor: transaction.destinationAmountMinor,
            occurredOn: transaction.occurredOn,
            occurredAt: transaction.occurredAt,
          })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              or(
                eq(transaction.accountId, acc.id),
                eq(transaction.destinationAccountId, acc.id),
              ),
            ),
          )
      : Promise.resolve([]),
    needsDaily
      ? getRatesToHome(homeCurrency, [acc.currency])
      : Promise.resolve(new Map()),
  ]);

  const balanceMinor = computeSqlBalanceMinor(acc, deltasMap);
  const daily = !acc.customRateToHome ? ratesMap.get(acc.currency) : undefined;
  const effectiveRate = resolveEffectiveRate({
    currency: acc.currency,
    homeCurrency,
    customRateToHome: acc.customRateToHome,
    dailyRate: daily ? { rate: daily.rate, date: daily.date } : null,
  });
  const balanceHomeMinor = effectiveRate
    ? convertMinorUnits(
        balanceMinor,
        acc.currency,
        homeCurrency,
        effectiveRate.rate,
      )
    : null;

  const todayIso = getTodayInTimeZone(options?.timeZone, options?.now);
  const creditSummary =
    acc.type === "credit"
      ? computeCreditSummary(
          {
            id: acc.id,
            openingBalanceMinor: acc.openingBalanceMinor,
            createdOn: toLocalIsoDateInTimeZone(
              acc.createdAt,
              options?.timeZone,
            ),
            creditBillingMode: acc.creditBillingMode ?? "statement",
            creditLimitMinor: acc.creditLimitMinor,
            creditDueDay: acc.creditDueDay,
            creditDueAfterDays: acc.creditDueAfterDays,
            certificateAmountMinor: acc.certificateAmountMinor,
            certificatePercentage: acc.certificatePercentage,
          },
          creditTxRows,
          todayIso,
        )
      : null;

  return {
    ...acc,
    balanceMinor,
    balanceHomeMinor,
    effectiveRate,
    creditSummary,
  };
}

function validateMergedAccountReadSafety(params: {
  type: AccountType;
  currency: string;
  homeCurrency: string;
  balanceMinor: number;
  customRateToHome: string | null;
  dailyRateToHome?: string | null;
  creditLimitMinor: number | null;
  certificateAmountMinor: number | null;
  certificatePercentage: string | null;
}): { ok: true } | { ok: false; error: string } {
  try {
    const rate =
      params.currency === params.homeCurrency
        ? null
        : (params.customRateToHome ?? params.dailyRateToHome ?? null);
    if (rate) {
      convertMinorUnits(
        params.balanceMinor,
        params.currency,
        params.homeCurrency,
        rate,
      );
    }
    if (params.type === "credit") {
      const derivedLimit = deriveCreditLimitMinor({
        creditLimitMinor: params.creditLimitMinor,
        certificateAmountMinor: params.certificateAmountMinor,
        certificatePercentage: params.certificatePercentage,
      });
      if (derivedLimit !== null && derivedLimit > MAX_AMOUNT_MINOR) {
        return {
          ok: false,
          error: "Derived credit limit exceeds maximum allowed amount",
        };
      }
    }
  } catch {
    return {
      ok: false,
      error: "Account amounts or rates would overflow safe integer bounds",
    };
  }
  return { ok: true };
}

export async function createAccount(
  userId: string,
  input: CreateAccountInput,
): Promise<
  | { ok: true; account: FinancialAccountRow; homeCurrency: string; activeCurrencies: string[]; timezone: string | null }
  | { ok: false; status: number; code: string; error: string }
> {
  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);
    const { homeCurrency, activeCurrencies } = settings;

    if (!activeCurrencies.includes(input.currency)) {
      return {
        ok: false as const,
        status: 400,
        code: "INACTIVE_CURRENCY",
        error: `Currency ${input.currency} is not enabled`,
      };
    }

    const isCredit = input.type === "credit";
    const billingMode = isCredit
      ? (input.creditBillingMode ?? "statement")
      : null;

    const openingBalanceMinor = input.openingBalanceMinor ?? 0;
    const customRateToHome =
      input.currency !== homeCurrency ? (input.customRateToHome ?? null) : null;
    const creditLimitMinor = isCredit ? (input.creditLimitMinor ?? null) : null;
    const certificateAmountMinor = isCredit
      ? (input.certificateAmountMinor ?? null)
      : null;
    const certificatePercentage = isCredit
      ? (input.certificatePercentage ?? null)
      : null;

    const safety = validateMergedAccountReadSafety({
      type: input.type,
      currency: input.currency,
      homeCurrency,
      balanceMinor: openingBalanceMinor,
      customRateToHome,
      creditLimitMinor,
      certificateAmountMinor,
      certificatePercentage,
    });
    if (!safety.ok) {
      return {
        ok: false as const,
        status: 400,
        code: "ACCOUNT_OVERFLOW",
        error: safety.error,
      };
    }

    const includeInSpendable =
      input.includeInSpendable ??
      defaultIncludeInSpendable(input.type, input.currency, homeCurrency);

    const [created] = await tx
      .insert(financialAccount)
      .values({
        userId,
        name: input.name.trim(),
        type: input.type,
        currency: input.currency,
        openingBalanceMinor,
        includeInSpendable,
        customRateToHome,
        sortOrder: input.sortOrder ?? 0,
        creditBillingMode: billingMode,
        creditLimitMinor,
        creditDueDay:
          isCredit && billingMode === "statement"
            ? (input.creditDueDay ?? 25)
            : null,
        creditDueAfterDays:
          isCredit && billingMode === "per_purchase"
            ? (input.creditDueAfterDays ?? 30)
            : null,
        certificateAmountMinor,
        certificatePercentage,
        certificateEndDate: isCredit ? (input.certificateEndDate ?? null) : null,
      })
      .returning();

    return {
      ok: true as const,
      account: created,
      homeCurrency,
      activeCurrencies,
      timezone: settings.timezone,
    };
  });
}

export async function updateAccount(
  userId: string,
  accountId: string,
  input: UpdateAccountInput,
): Promise<
  | { ok: true; account: FinancialAccountRow; homeCurrency: string; activeCurrencies: string[]; timezone: string | null }
  | { ok: false; status: number; code: string; error: string }
> {
  return db.transaction(async (tx) => {
    const settings = await lockUserSettingsTx(tx, userId);
    const { homeCurrency, activeCurrencies } = settings;

    const [existing] = await tx
      .select()
      .from(financialAccount)
      .where(
        and(
          eq(financialAccount.userId, userId),
          eq(financialAccount.id, accountId),
        ),
      )
      .for("update");

    if (!existing) {
      return {
        ok: false as const,
        status: 404,
        code: "NOT_FOUND",
        error: "Account not found",
      };
    }

    const nextType = input.type ?? existing.type;
    const nextCurrency = input.currency ?? existing.currency;

    if (
      input.currency !== undefined &&
      input.currency !== existing.currency &&
      !activeCurrencies.includes(input.currency)
    ) {
      return {
        ok: false as const,
        status: 400,
        code: "INACTIVE_CURRENCY",
        error: `Currency ${input.currency} is not enabled`,
      };
    }

    const currencyChanged = nextCurrency !== existing.currency;
    const typeChanged = nextType !== existing.type;

    // F11: Account type and currency are immutable once the account has ANY transaction,
    // including soft-deleted ones and incoming transfers.
    if (currencyChanged || typeChanged) {
      const [txRef] = await tx
        .select({ id: transaction.id })
        .from(transaction)
        .where(
          and(
            eq(transaction.userId, userId),
            or(
              eq(transaction.accountId, accountId),
              eq(transaction.destinationAccountId, accountId),
            ),
          ),
        )
        .limit(1);

      if (txRef) {
        return {
          ok: false as const,
          status: 409,
          code: "ACCOUNT_HAS_TRANSACTIONS",
          error:
            "Cannot change account type or currency once the account has transactions",
        };
      }
    }

    const deltas = await getAccountDeltasSql(userId, [accountId], tx);
    const nextOpeningBalance =
      input.openingBalanceMinor ?? existing.openingBalanceMinor;

    let mergedBalanceMinor: number;
    try {
      mergedBalanceMinor = computeSqlBalanceMinor(
        {
          id: accountId,
          type: nextType,
          openingBalanceMinor: nextOpeningBalance,
        },
        deltas,
      );
    } catch {
      return {
        ok: false as const,
        status: 400,
        code: "ACCOUNT_OVERFLOW",
        error: "Account balance would overflow safe integer bounds",
      };
    }

    // F12 + N3: An archived credit account cannot owe money (validated on merged archived state and merged balance).
    const nextArchived = input.archived ?? existing.archived;
    if (nextArchived && nextType === "credit" && mergedBalanceMinor > 0) {
      return {
        ok: false as const,
        status: 409,
        code: "CREDIT_OWES_MONEY",
        error: "An archived credit account cannot owe money",
      };
    }

    const isCredit = nextType === "credit";
    const nextBillingMode = isCredit
      ? (input.creditBillingMode ?? existing.creditBillingMode ?? "statement")
      : null;

    const nextCustomRate =
      nextCurrency === homeCurrency
        ? null
        : input.customRateToHome !== undefined
          ? input.customRateToHome
          : existing.customRateToHome;
    const nextCreditLimit = isCredit
      ? input.creditLimitMinor !== undefined
        ? input.creditLimitMinor
        : existing.creditLimitMinor
      : null;
    const nextCertAmount = isCredit
      ? input.certificateAmountMinor !== undefined
        ? input.certificateAmountMinor
        : existing.certificateAmountMinor
      : null;
    const nextCertPct = isCredit
      ? input.certificatePercentage !== undefined
        ? input.certificatePercentage
        : existing.certificatePercentage
      : null;

    const safety = validateMergedAccountReadSafety({
      type: nextType,
      currency: nextCurrency,
      homeCurrency,
      balanceMinor: mergedBalanceMinor,
      customRateToHome: nextCustomRate,
      creditLimitMinor: nextCreditLimit,
      certificateAmountMinor: nextCertAmount,
      certificatePercentage: nextCertPct,
    });
    if (!safety.ok) {
      return {
        ok: false as const,
        status: 400,
        code: "ACCOUNT_OVERFLOW",
        error: safety.error,
      };
    }

    const updates: Partial<typeof financialAccount.$inferInsert> = {};
    if (input.name !== undefined) updates.name = input.name.trim();
    if (input.type !== undefined) updates.type = input.type;
    if (input.currency !== undefined) updates.currency = input.currency;
    if (input.openingBalanceMinor !== undefined)
      updates.openingBalanceMinor = input.openingBalanceMinor;
    if (input.includeInSpendable !== undefined)
      updates.includeInSpendable = input.includeInSpendable;
    updates.customRateToHome = nextCustomRate;
    if (input.archived !== undefined) updates.archived = input.archived;
    if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;

    if (!isCredit) {
      updates.creditBillingMode = null;
      updates.creditLimitMinor = null;
      updates.creditDueDay = null;
      updates.creditDueAfterDays = null;
      updates.certificateAmountMinor = null;
      updates.certificatePercentage = null;
      updates.certificateEndDate = null;
    } else {
      updates.creditBillingMode = nextBillingMode;
      updates.creditLimitMinor = nextCreditLimit;
      if (nextBillingMode === "statement") {
        updates.creditDueDay = input.creditDueDay ?? existing.creditDueDay ?? 25;
        updates.creditDueAfterDays = null;
      } else {
        updates.creditDueDay = null;
        updates.creditDueAfterDays =
          input.creditDueAfterDays ?? existing.creditDueAfterDays ?? 30;
      }
      updates.certificateAmountMinor = nextCertAmount;
      updates.certificatePercentage = nextCertPct;
      if (input.certificateEndDate !== undefined)
        updates.certificateEndDate = input.certificateEndDate;
    }

    const [updated] = await tx
      .update(financialAccount)
      .set(updates)
      .where(
        and(
          eq(financialAccount.userId, userId),
          eq(financialAccount.id, accountId),
        ),
      )
      .returning();

    if (!updated) {
      return {
        ok: false as const,
        status: 404,
        code: "NOT_FOUND",
        error: "Account not found",
      };
    }

    return {
      ok: true as const,
      account: updated,
      homeCurrency,
      activeCurrencies,
      timezone: settings.timezone,
    };
  });
}

/**
 * Returns active currencies in use by the user's non-archived accounts (without
 * custom rates) or active recurring items, so rates are only fetched for active
 * currencies that actually need a daily rate.
 */
export async function getUserCurrenciesNeedingDailyRates(
  userId: string,
  homeCurrency: string,
  activeCurrencies: readonly string[],
): Promise<string[]> {
  const activeSet = new Set(activeCurrencies);
  const [accountRows, recurringRows] = await Promise.all([
    db
      .select({
        currency: financialAccount.currency,
        customRateToHome: financialAccount.customRateToHome,
      })
      .from(financialAccount)
      .where(
        and(
          eq(financialAccount.userId, userId),
          eq(financialAccount.archived, false),
        ),
      ),
    db
      .select({ currency: recurringItem.currency })
      .from(recurringItem)
      .where(
        and(eq(recurringItem.userId, userId), eq(recurringItem.active, true)),
      ),
  ]);

  const set = new Set<string>();
  for (const row of accountRows) {
    if (
      row.currency !== homeCurrency &&
      !row.customRateToHome &&
      activeSet.has(row.currency)
    ) {
      set.add(row.currency);
    }
  }
  for (const row of recurringRows) {
    if (row.currency !== homeCurrency && activeSet.has(row.currency)) {
      set.add(row.currency);
    }
  }
  return Array.from(set);
}
