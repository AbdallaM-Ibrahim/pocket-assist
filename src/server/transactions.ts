import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  or,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";
import type { TransactionType } from "@/domain/accounts";
import {
  getTodayInTimeZone,
  isBoundedIsoDate,
} from "@/domain/dates";
import { computeImpliedRate, convertMinorUnits } from "@/domain/exchange";
import { toSafeInteger } from "@/domain/money";
import { getAccountDeltasSql } from "./accounts";
import { db } from "./db";
import {
  category,
  financialAccount,
  period,
  transaction,
  type FinancialAccountRow,
  type TransactionRow,
} from "./db/schema";
import { lockUserSettingsTx, type DbOrTx } from "./users";

const uuidValidator = z.string().uuid();

export interface TransactionWithDetails extends TransactionRow {
  accountName: string;
  destinationAccountName: string | null;
  destinationCurrency: string | null;
  categoryName: string | null;
  categoryIcon: string | null;
  categoryIsSystem: boolean;
}

export interface ListTransactionsFilter {
  accountId?: string;
  categoryId?: string;
  untracked?: boolean;
  type?: TransactionType;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface CreateTransactionInput {
  id: string;
  accountId: string;
  type: TransactionType;
  amountMinor: number;
  categoryId?: string | null;
  occurredOn?: string;
  note?: string | null;
  destinationAccountId?: string | null;
  destinationAmountMinor?: number | null;
  originalAmountMinor?: number | null;
  originalCurrency?: string | null;
}

export interface UpdateTransactionInput {
  accountId?: string;
  type?: TransactionType;
  amountMinor?: number;
  categoryId?: string | null;
  occurredOn?: string;
  note?: string | null;
  destinationAccountId?: string | null;
  destinationAmountMinor?: number | null;
  originalAmountMinor?: number | null;
  originalCurrency?: string | null;
}

interface CursorPayload {
  occurredOn: string;
  createdAt: string;
  id: string;
}

export function encodeCursor(row: {
  occurredOn: string;
  createdAt: Date;
  id: string;
}): string {
  const payload: CursorPayload = {
    occurredOn: row.occurredOn,
    createdAt: row.createdAt.toISOString(),
    id: row.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): CursorPayload | null {
  if (cursor.length === 0 || cursor.length > 512) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return null;
  }
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const keys = Object.keys(parsed as Record<string, unknown>);
    if (keys.length !== 3) {
      return null;
    }
    const record = parsed as Partial<CursorPayload>;
    if (
      typeof record.occurredOn !== "string" ||
      !isBoundedIsoDate(record.occurredOn) ||
      typeof record.createdAt !== "string" ||
      typeof record.id !== "string" ||
      !uuidValidator.safeParse(record.id).success
    ) {
      return null;
    }
    const createdDate = new Date(record.createdAt);
    if (
      Number.isNaN(createdDate.getTime()) ||
      createdDate.toISOString() !== record.createdAt
    ) {
      return null;
    }
    // Canonical round-trip check
    const canonical = encodeCursor({
      occurredOn: record.occurredOn,
      createdAt: createdDate,
      id: record.id,
    });
    if (canonical !== cursor) {
      return null;
    }
    return {
      occurredOn: record.occurredOn,
      createdAt: record.createdAt,
      id: record.id,
    };
  } catch {
    return null;
  }
}

async function hydrateTransactions(
  userId: string,
  rows: TransactionRow[],
  conn: DbOrTx = db,
): Promise<TransactionWithDetails[]> {
  if (rows.length === 0) {
    return [];
  }

  const [accounts, categories] = await Promise.all([
    conn
      .select({
        id: financialAccount.id,
        name: financialAccount.name,
        currency: financialAccount.currency,
      })
      .from(financialAccount)
      .where(eq(financialAccount.userId, userId)),
    conn
      .select({
        id: category.id,
        name: category.name,
        icon: category.icon,
        isSystem: category.isSystem,
      })
      .from(category)
      .where(eq(category.userId, userId)),
  ]);

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  return rows.map((row) => {
    const acc = accountMap.get(row.accountId);
    const dest = row.destinationAccountId
      ? accountMap.get(row.destinationAccountId)
      : undefined;
    const cat = row.categoryId ? categoryMap.get(row.categoryId) : undefined;

    return {
      ...row,
      accountName: acc?.name ?? "",
      destinationAccountName: dest?.name ?? null,
      destinationCurrency: dest?.currency ?? null,
      categoryName: cat?.name ?? null,
      categoryIcon: cat?.icon ?? null,
      categoryIsSystem: cat?.isSystem ?? false,
    };
  });
}

export async function listTransactions(
  userId: string,
  filter: ListTransactionsFilter = {},
): Promise<
  | {
      ok: true;
      transactions: TransactionWithDetails[];
      nextCursor: string | null;
    }
  | { ok: false; status: number; error: string }
> {
  const limit = Math.min(Math.max(filter.limit ?? 30, 1), 100);
  const conditions: SQL[] = [
    eq(transaction.userId, userId),
    isNull(transaction.deletedAt),
  ];

  if (filter.accountId) {
    const matchAccount = or(
      eq(transaction.accountId, filter.accountId),
      eq(transaction.destinationAccountId, filter.accountId),
    );
    if (matchAccount) {
      conditions.push(matchAccount);
    }
  }
  if (filter.untracked) {
    // N7: Same Untracked predicate as Insights: Untracked category OR no category (expense), plus adjustments.
    const [untrackedCat] = await db
      .select({ id: category.id })
      .from(category)
      .where(
        and(
          eq(category.userId, userId),
          eq(category.isSystem, true),
          eq(category.kind, "expense"),
        ),
      )
      .limit(1);

    const expenseUntrackedCond = untrackedCat
      ? or(
          isNull(transaction.categoryId),
          eq(transaction.categoryId, untrackedCat.id),
        )
      : isNull(transaction.categoryId);

    const untrackedCond = or(
      eq(transaction.type, "adjustment"),
      and(eq(transaction.type, "expense"), expenseUntrackedCond),
    );
    if (untrackedCond) {
      conditions.push(untrackedCond);
    }
  } else if (filter.categoryId) {
    conditions.push(eq(transaction.categoryId, filter.categoryId));
  }
  if (filter.type) {
    conditions.push(eq(transaction.type, filter.type));
  }
  if (filter.from) {
    conditions.push(gte(transaction.occurredOn, filter.from));
  }
  if (filter.to) {
    conditions.push(lte(transaction.occurredOn, filter.to));
  }
  if (filter.cursor) {
    const decoded = decodeCursor(filter.cursor);
    if (!decoded) {
      return { ok: false, status: 400, error: "Invalid pagination cursor" };
    }
    const cursorDate = new Date(decoded.createdAt);
    const cursorCondition = or(
      lt(transaction.occurredOn, decoded.occurredOn),
      and(
        eq(transaction.occurredOn, decoded.occurredOn),
        lt(transaction.createdAt, cursorDate),
      ),
      and(
        eq(transaction.occurredOn, decoded.occurredOn),
        eq(transaction.createdAt, cursorDate),
        lt(transaction.id, decoded.id),
      ),
    );
    if (cursorCondition) {
      conditions.push(cursorCondition);
    }
  }

  const rows = await db
    .select()
    .from(transaction)
    .where(and(...conditions))
    .orderBy(
      desc(transaction.occurredOn),
      desc(transaction.createdAt),
      desc(transaction.id),
    )
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow ? encodeCursor(lastRow) : null;

  const hydrated = await hydrateTransactions(userId, pageRows);
  return { ok: true, transactions: hydrated, nextCursor };
}

export async function getTransactionById(
  userId: string,
  id: string,
): Promise<TransactionWithDetails | null> {
  const [row] = await db
    .select()
    .from(transaction)
    .where(
      and(
        eq(transaction.userId, userId),
        eq(transaction.id, id),
        isNull(transaction.deletedAt),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const [hydrated] = await hydrateTransactions(userId, [row]);
  return hydrated ?? null;
}

/**
 * Returns the source account of the most recently CREATED non-deleted
 * transaction whose account is still active, with deterministic tie-break (C9).
 */
export async function getLastUsedAccountId(
  userId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ accountId: transaction.accountId })
    .from(transaction)
    .innerJoin(
      financialAccount,
      and(
        eq(financialAccount.id, transaction.accountId),
        eq(financialAccount.userId, userId),
        eq(financialAccount.archived, false),
      ),
    )
    .where(and(eq(transaction.userId, userId), isNull(transaction.deletedAt)))
    .orderBy(desc(transaction.createdAt), desc(transaction.id))
    .limit(1);
  return row?.accountId ?? null;
}

type ValidationError = { ok: false; status: number; code?: string; error: string };
type ResolvedTxValues = {
  ok: true;
  values: {
    accountId: string;
    type: TransactionType;
    amountMinor: number;
    currency: string;
    categoryId: string | null;
    occurredOn: string;
    occurredAt: Date;
    note: string | null;
    destinationAccountId: string | null;
    destinationAmountMinor: number | null;
    exchangeRate: string | null;
    originalAmountMinor: number | null;
    originalCurrency: string | null;
  };
  lockedAccounts: FinancialAccountRow[];
};

class BalanceOverflowRollback extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BalanceOverflowRollback";
  }
}

class ArchivedCreditOwesRollback extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchivedCreditOwesRollback";
  }
}

export async function verifyArchivedCreditZeroBalanceTx(
  tx: DbOrTx,
  userId: string,
  accounts: readonly FinancialAccountRow[],
): Promise<void> {
  const archivedCredits = accounts.filter(
    (a) => a.archived && a.type === "credit",
  );
  if (archivedCredits.length === 0) return;

  const deltas = await getAccountDeltasSql(
    userId,
    archivedCredits.map((a) => a.id),
    tx,
  );
  for (const acc of archivedCredits) {
    const delta = deltas.get(acc.id);
    const txDelta = delta ? delta.credit : BigInt(0);
    const balance = BigInt(acc.openingBalanceMinor) + txDelta;
    if (balance > BigInt(0)) {
      throw new ArchivedCreditOwesRollback(
        "This change would leave an archived credit account owing money. Restore the account first.",
      );
    }
  }
}

export async function verifyAccountsBalanceSafeTx(
  tx: DbOrTx,
  userId: string,
  homeCurrency: string,
  accounts: readonly FinancialAccountRow[],
): Promise<void> {
  if (accounts.length === 0) return;
  const deltas = await getAccountDeltasSql(
    userId,
    accounts.map((a) => a.id),
    tx,
  );
  for (const acc of accounts) {
    const delta = deltas.get(acc.id);
    const txDelta = delta
      ? acc.type === "credit"
        ? delta.credit
        : delta.nonCredit
      : BigInt(0);
    let balanceMinor: number;
    try {
      balanceMinor = toSafeInteger(
        BigInt(acc.openingBalanceMinor) + txDelta,
        "Account balance",
      );
      if (acc.currency !== homeCurrency && acc.customRateToHome) {
        convertMinorUnits(
          balanceMinor,
          acc.currency,
          homeCurrency,
          acc.customRateToHome,
        );
      }
    } catch {
      throw new BalanceOverflowRollback(
        "Transaction would push an account balance beyond safe integer bounds",
      );
    }
  }
}

export async function validateAndResolveTransactionValuesTx(
  tx: DbOrTx,
  userId: string,
  settings: {
    timezone: string | null;
    homeCurrency: string;
    activeCurrencies: readonly string[];
  },
  input: {
    accountId: string;
    type: TransactionType;
    amountMinor: number;
    categoryId: string | null;
    occurredOn: string;
    occurredAt: Date;
    note: string | null;
    destinationAccountId: string | null;
    destinationAmountMinor: number | null;
    originalAmountMinor: number | null;
    originalCurrency: string | null;
  },
  extraAccountIdsToLock: readonly string[] = [],
  options?: {
    isNew?: boolean;
    existingAccountId?: string;
    existingDestinationAccountId?: string | null;
  },
): Promise<ValidationError | ResolvedTxValues> {
  if (!isBoundedIsoDate(input.occurredOn)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid transaction date (must be within 2000-2100)",
    };
  }

  const todayIso = getTodayInTimeZone(settings.timezone);
  if (input.occurredOn > todayIso) {
    return {
      ok: false,
      status: 400,
      error: "Future-dated transactions are not allowed",
    };
  }

  if (input.type === "adjustment") {
    if (input.amountMinor === 0) {
      return {
        ok: false,
        status: 400,
        error: "Adjustment amount must be non-zero",
      };
    }
  } else if (input.amountMinor <= 0) {
    return {
      ok: false,
      status: 400,
      error: "Amount must be a positive integer",
    };
  }

  // Lock all involved account rows in deterministic id order (F11).
  const idsToLock = Array.from(
    new Set(
      [
        input.accountId,
        input.type === "transfer" ? input.destinationAccountId : null,
        ...extraAccountIdsToLock,
      ].filter((v): v is string => Boolean(v)),
    ),
  );

  const lockedAccounts = await tx
    .select()
    .from(financialAccount)
    .where(
      and(
        eq(financialAccount.userId, userId),
        inArray(financialAccount.id, idsToLock),
      ),
    )
    .orderBy(asc(financialAccount.id))
    .for("update");

  const accountById = new Map(lockedAccounts.map((a) => [a.id, a]));
  const sourceAccount = accountById.get(input.accountId);

  if (!sourceAccount) {
    return { ok: false, status: 404, error: "Account not found" };
  }

  const isNew = options?.isNew ?? false;
  if (
    sourceAccount.archived &&
    (isNew || sourceAccount.id !== options?.existingAccountId)
  ) {
    return {
      ok: false,
      status: 400,
      code: "ACCOUNT_ARCHIVED",
      error: "Cannot post a transaction to an archived account",
    };
  }

  if (input.type === "transfer") {
    if (!input.destinationAccountId) {
      return {
        ok: false,
        status: 400,
        error: "Transfer requires a destination account",
      };
    }
    if (input.destinationAccountId === input.accountId) {
      return {
        ok: false,
        status: 400,
        error: "Transfer source and destination accounts must differ",
      };
    }

    const destAccount = accountById.get(input.destinationAccountId);
    if (!destAccount) {
      return { ok: false, status: 404, error: "Destination account not found" };
    }
    if (
      destAccount.archived &&
      (isNew || destAccount.id !== options?.existingDestinationAccountId)
    ) {
      return {
        ok: false,
        status: 400,
        code: "ACCOUNT_ARCHIVED",
        error: "Cannot transfer to an archived account",
      };
    }

    let destinationAmountMinor: number;
    let exchangeRate: string;

    if (sourceAccount.currency === destAccount.currency) {
      destinationAmountMinor = input.amountMinor;
      exchangeRate = "1";
    } else if (
      input.destinationAmountMinor !== null &&
      input.destinationAmountMinor > 0
    ) {
      destinationAmountMinor = input.destinationAmountMinor;
      exchangeRate = computeImpliedRate(
        input.amountMinor,
        sourceAccount.currency,
        destinationAmountMinor,
        destAccount.currency,
      );
    } else {
      return {
        ok: false,
        status: 400,
        error:
          "Cross-currency transfer requires destinationAmountMinor",
      };
    }

    return {
      ok: true,
      values: {
        accountId: sourceAccount.id,
        type: "transfer",
        amountMinor: input.amountMinor,
        currency: sourceAccount.currency,
        categoryId: null,
        occurredOn: input.occurredOn,
        occurredAt: input.occurredAt,
        note: input.note?.trim() || null,
        destinationAccountId: destAccount.id,
        destinationAmountMinor,
        exchangeRate,
        originalAmountMinor: null,
        originalCurrency: null,
      },
      lockedAccounts,
    };
  }

  let resolvedCategoryId: string | null = null;
  if (input.categoryId) {
    const [cat] = await tx
      .select()
      .from(category)
      .where(
        and(eq(category.userId, userId), eq(category.id, input.categoryId)),
      )
      .limit(1);

    if (!cat) {
      return { ok: false, status: 404, error: "Category not found" };
    }

    if (
      (input.type === "expense" && cat.kind !== "expense") ||
      (input.type === "income" && cat.kind !== "income")
    ) {
      return {
        ok: false,
        status: 400,
        error: "Category kind does not match transaction type",
      };
    }
    resolvedCategoryId = cat.id;
  }

  if (
    (input.originalAmountMinor !== null) !==
    (input.originalCurrency !== null)
  ) {
    return {
      ok: false,
      status: 400,
      error: "originalAmountMinor and originalCurrency must be provided together",
    };
  }

  if (
    input.originalCurrency !== null &&
    !settings.activeCurrencies.includes(input.originalCurrency)
  ) {
    return {
      ok: false,
      status: 400,
      code: "INACTIVE_CURRENCY",
      error: `Currency ${input.originalCurrency} is not enabled`,
    };
  }

  const hasOriginal =
    input.originalAmountMinor !== null &&
    input.originalCurrency !== null &&
    input.originalCurrency !== sourceAccount.currency;

  return {
    ok: true,
    values: {
      accountId: sourceAccount.id,
      type: input.type,
      amountMinor: input.amountMinor,
      currency: sourceAccount.currency,
      categoryId: resolvedCategoryId,
      occurredOn: input.occurredOn,
      occurredAt: input.occurredAt,
      note: input.note?.trim() || null,
      destinationAccountId: null,
      destinationAmountMinor: null,
      exchangeRate: null,
      originalAmountMinor: hasOriginal ? input.originalAmountMinor : null,
      originalCurrency: hasOriginal ? input.originalCurrency : null,
    },
    lockedAccounts,
  };
}

export async function createTransaction(
  userId: string,
  input: CreateTransactionInput,
): Promise<
  | { ok: true; created: boolean; transaction: TransactionWithDetails }
  | ValidationError
> {
  try {
    return await db.transaction(async (tx) => {
      const settings = await lockUserSettingsTx(tx, userId);

      // Check existing row INCLUDING soft-deleted rows (S4).
      const [existingRaw] = await tx
        .select()
        .from(transaction)
        .where(and(eq(transaction.userId, userId), eq(transaction.id, input.id)))
        .limit(1);

      if (existingRaw) {
        if (existingRaw.deletedAt !== null) {
          return {
            ok: false as const,
            status: 410,
            error: "Transaction was already deleted",
          };
        }
        const [hydrated] = await hydrateTransactions(userId, [existingRaw], tx);
        if (hydrated) {
          return { ok: true as const, created: false, transaction: hydrated };
        }
      }

      const occurredOn =
        input.occurredOn ?? getTodayInTimeZone(settings.timezone);
      const occurredAt = new Date();

      const resolved = await validateAndResolveTransactionValuesTx(
        tx,
        userId,
        settings,
        {
          accountId: input.accountId,
          type: input.type,
          amountMinor: input.amountMinor,
          categoryId: input.categoryId ?? null,
          occurredOn,
          occurredAt,
          note: input.note ?? null,
          destinationAccountId: input.destinationAccountId ?? null,
          destinationAmountMinor: input.destinationAmountMinor ?? null,
          originalAmountMinor: input.originalAmountMinor ?? null,
          originalCurrency: input.originalCurrency ?? null,
        },
        [],
        { isNew: true },
      );

      if (!resolved.ok) {
        return resolved;
      }

      const inserted = await tx
        .insert(transaction)
        .values({
          id: input.id,
          userId,
          ...resolved.values,
        })
        .onConflictDoNothing({
          target: [transaction.userId, transaction.id],
        })
        .returning();

      if (inserted.length > 0) {
        await verifyAccountsBalanceSafeTx(
          tx,
          userId,
          settings.homeCurrency,
          resolved.lockedAccounts,
        );
      }

      const [afterRaw] = await tx
        .select()
        .from(transaction)
        .where(and(eq(transaction.userId, userId), eq(transaction.id, input.id)))
        .limit(1);

      if (!afterRaw) {
        return {
          ok: false as const,
          status: 500,
          error: "Failed to persist transaction",
        };
      }
      if (afterRaw.deletedAt !== null) {
        return {
          ok: false as const,
          status: 410,
          error: "Transaction was already deleted",
        };
      }

      const [finalRow] = await hydrateTransactions(userId, [afterRaw], tx);
      if (!finalRow) {
        return {
          ok: false as const,
          status: 500,
          error: "Failed to persist transaction",
        };
      }

      return {
        ok: true as const,
        created: inserted.length > 0,
        transaction: finalRow,
      };
    });
  } catch (err) {
    if (err instanceof BalanceOverflowRollback) {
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

export async function updateTransaction(
  userId: string,
  id: string,
  input: UpdateTransactionInput,
): Promise<
  | { ok: true; transaction: TransactionWithDetails }
  | ValidationError
> {
  try {
    return await db.transaction(async (tx) => {
      const settings = await lockUserSettingsTx(tx, userId);

      const [existing] = await tx
        .select()
        .from(transaction)
        .where(
          and(
            eq(transaction.userId, userId),
            eq(transaction.id, id),
            isNull(transaction.deletedAt),
          ),
        )
        .for("update");

      if (!existing) {
        return { ok: false as const, status: 404, error: "Transaction not found" };
      }

      const nextType = input.type ?? existing.type;
      const nextOccurredOn = input.occurredOn ?? existing.occurredOn;

      // Check if this transaction is the salary transaction of a period (I1, N5).
      if (nextType !== "income" || nextOccurredOn !== existing.occurredOn) {
        const [linkedPeriod] = await tx
          .select({ id: period.id })
          .from(period)
          .where(
            and(
              eq(period.userId, userId),
              eq(period.salaryTransactionId, id),
            ),
          )
          .limit(1);
        if (linkedPeriod) {
          if (nextType !== "income") {
            return {
              ok: false as const,
              status: 409,
              code: "SALARY_TRANSACTION_TYPE_LOCKED",
              error:
                "The salary transaction that started a period must remain an income transaction",
            };
          }
          return {
            ok: false as const,
            status: 409,
            code: "SALARY_TRANSACTION_DATE_LOCKED",
            error:
              "The date of a salary transaction that started a period cannot be changed",
          };
        }
      }

      const resolved = await validateAndResolveTransactionValuesTx(
        tx,
        userId,
        settings,
        {
          accountId: input.accountId ?? existing.accountId,
          type: nextType,
          amountMinor: input.amountMinor ?? existing.amountMinor,
          categoryId:
            input.categoryId !== undefined
              ? input.categoryId
              : existing.categoryId,
          occurredOn: input.occurredOn ?? existing.occurredOn,
          occurredAt: existing.occurredAt,
          note: input.note !== undefined ? input.note : existing.note,
          destinationAccountId:
            input.destinationAccountId !== undefined
              ? input.destinationAccountId
              : existing.destinationAccountId,
          destinationAmountMinor:
            input.destinationAmountMinor !== undefined
              ? input.destinationAmountMinor
              : existing.destinationAmountMinor,
          originalAmountMinor:
            input.originalAmountMinor !== undefined
              ? input.originalAmountMinor
              : existing.originalAmountMinor,
          originalCurrency:
            input.originalCurrency !== undefined
              ? input.originalCurrency
              : existing.originalCurrency,
        },
        [
          existing.accountId,
          ...(existing.destinationAccountId
            ? [existing.destinationAccountId]
            : []),
        ],
        {
          isNew: false,
          existingAccountId: existing.accountId,
          existingDestinationAccountId: existing.destinationAccountId,
        },
      );

      if (!resolved.ok) {
        return resolved;
      }

      const [updatedRow] = await tx
        .update(transaction)
        .set(resolved.values)
        .where(
          and(
            eq(transaction.userId, userId),
            eq(transaction.id, id),
            isNull(transaction.deletedAt),
          ),
        )
        .returning();

      if (!updatedRow) {
        return { ok: false as const, status: 404, error: "Transaction not found" };
      }

      await verifyAccountsBalanceSafeTx(
        tx,
        userId,
        settings.homeCurrency,
        resolved.lockedAccounts,
      );
      await verifyArchivedCreditZeroBalanceTx(
        tx,
        userId,
        resolved.lockedAccounts,
      );

      const [hydrated] = await hydrateTransactions(userId, [updatedRow], tx);
      if (!hydrated) {
        return { ok: false as const, status: 404, error: "Transaction not found" };
      }

      return { ok: true as const, transaction: hydrated };
    });
  } catch (err) {
    if (err instanceof BalanceOverflowRollback) {
      return {
        ok: false,
        status: 400,
        code: "BALANCE_OVERFLOW",
        error: err.message,
      };
    }
    if (err instanceof ArchivedCreditOwesRollback) {
      return {
        ok: false,
        status: 409,
        code: "ARCHIVED_CREDIT_OWES_MONEY",
        error: err.message,
      };
    }
    throw err;
  }
}

/**
 * Soft-deletes a transaction so a replayed create with the same id never
 * resurrects it (S4).
 * I1: Rejects deleting the salary transaction that started a period (409).
 * I4: Rejects deleting a transaction if it would leave an archived credit
 *     account owing money (409).
 */
export async function deleteTransaction(
  userId: string,
  id: string,
): Promise<
  | { ok: true }
  | { ok: false; status: number; code?: string; error: string }
> {
  try {
    return await db.transaction(async (tx) => {
      await lockUserSettingsTx(tx, userId);

      const [existing] = await tx
        .select()
        .from(transaction)
        .where(
          and(
            eq(transaction.userId, userId),
            eq(transaction.id, id),
            isNull(transaction.deletedAt),
          ),
        )
        .for("update");

      if (!existing) {
        return {
          ok: false as const,
          status: 404,
          code: "NOT_FOUND",
          error: "Transaction not found",
        };
      }

      const [linkedPeriod] = await tx
        .select({ id: period.id })
        .from(period)
        .where(
          and(
            eq(period.userId, userId),
            eq(period.salaryTransactionId, id),
          ),
        )
        .limit(1);

      if (linkedPeriod) {
        return {
          ok: false as const,
          status: 409,
          code: "SALARY_TRANSACTION_LOCKED",
          error:
            "The salary transaction that started a period cannot be deleted on its own",
        };
      }

      const accountIdsToLock = Array.from(
        new Set(
          [existing.accountId, existing.destinationAccountId].filter(
            (v): v is string => Boolean(v),
          ),
        ),
      );

      const lockedAccounts = await tx
        .select()
        .from(financialAccount)
        .where(
          and(
            eq(financialAccount.userId, userId),
            inArray(financialAccount.id, accountIdsToLock),
          ),
        )
        .orderBy(asc(financialAccount.id))
        .for("update");

      await tx
        .update(transaction)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(transaction.userId, userId),
            eq(transaction.id, id),
            isNull(transaction.deletedAt),
          ),
        );

      await verifyArchivedCreditZeroBalanceTx(tx, userId, lockedAccounts);

      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof ArchivedCreditOwesRollback) {
      return {
        ok: false,
        status: 409,
        code: "ARCHIVED_CREDIT_OWES_MONEY",
        error: err.message,
      };
    }
    throw err;
  }
}
