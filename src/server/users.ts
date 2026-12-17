import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { cache } from "react";
import {
  canonicalizeTimeZone,
  DEFAULT_TIMEZONE,
  getTodayInTimeZone,
  isCurrentOrPreviousIsoWeek,
} from "@/domain/dates";
import {
  DEFAULT_ACTIVE_CURRENCIES,
  isSupportedCurrency,
} from "@/domain/money";
import { db } from "./db";
import {
  financialAccount,
  goal,
  period,
  potEntry,
  recurringItem,
  transaction,
  userSettings,
  type UserSettingsRow,
} from "./db/schema";

export type DbOrTx = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;

export interface UserSettingsPatch {
  homeCurrency?: string;
  activeCurrencies?: string[];
  locale?: string;
  timezone?: string;
  hideAmounts?: boolean;
  minimumMonthlySavingMinor?: number;
  dismissedRecapWeek?: string | null;
  lastCelebratedGoalMilestone?: number;
  lastCelebratedStreakMilestone?: number;
}

export function resolveEffectiveTimeZone(timezone: string | null): string {
  if (!timezone) return DEFAULT_TIMEZONE;
  return canonicalizeTimeZone(timezone) ?? DEFAULT_TIMEZONE;
}

export function normalizeActiveCurrencies(
  currencies: readonly string[],
  homeCurrency: string,
): string[] {
  const set = new Set<string>();
  if (isSupportedCurrency(homeCurrency)) {
    set.add(homeCurrency);
  }
  for (const code of currencies) {
    const upper = code.trim().toUpperCase();
    if (isSupportedCurrency(upper)) {
      set.add(upper);
    }
  }
  if (set.size === 0) {
    for (const code of DEFAULT_ACTIVE_CURRENCIES) {
      set.add(code);
    }
  }
  return Array.from(set);
}

export async function getOrCreateUserSettings(
  userId: string,
): Promise<UserSettingsRow> {
  await db
    .insert(userSettings)
    .values({ userId })
    .onConflictDoNothing({ target: userSettings.userId });

  const [row] = await db
    .select()
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);

  if (!row) {
    throw new Error(`Failed to load user settings for user ${userId}`);
  }

  return row;
}

/**
 * Ensures the user_settings row exists and locks it FOR UPDATE inside an
 * active transaction so currency invariants cannot race concurrent writes.
 */
export async function lockUserSettingsTx(
  tx: DbOrTx,
  userId: string,
): Promise<UserSettingsRow> {
  await tx
    .insert(userSettings)
    .values({ userId })
    .onConflictDoNothing({ target: userSettings.userId });

  const [row] = await tx
    .select()
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .for("update");

  if (!row) {
    throw new Error(`Failed to lock user settings for user ${userId}`);
  }

  return row;
}

/**
 * Per-request cached user settings reader for Server Components.
 */
export const getCachedUserSettings = cache(
  async (userId: string): Promise<UserSettingsRow> =>
    getOrCreateUserSettings(userId),
);

/**
 * Returns the set of currency codes currently referenced by any financial account
 * (active or archived), any recurring item, or any non-deleted transaction's
 * originalCurrency belonging to the user.
 */
export async function getLockedCurrenciesForUser(
  userId: string,
  conn: DbOrTx = db,
): Promise<Set<string>> {
  const [accountRows, recurringRows, txOriginalRows] = await Promise.all([
    conn
      .select({ currency: financialAccount.currency })
      .from(financialAccount)
      .where(eq(financialAccount.userId, userId)),
    conn
      .select({ currency: recurringItem.currency })
      .from(recurringItem)
      .where(eq(recurringItem.userId, userId)),
    conn
      .select({ currency: transaction.originalCurrency })
      .from(transaction)
      .where(
        and(
          eq(transaction.userId, userId),
          isNull(transaction.deletedAt),
          isNotNull(transaction.originalCurrency),
        ),
      ),
  ]);

  const locked = new Set<string>();
  for (const row of accountRows) locked.add(row.currency);
  for (const row of recurringRows) locked.add(row.currency);
  for (const row of txOriginalRows) {
    if (row.currency) locked.add(row.currency);
  }
  return locked;
}

/**
 * Returns true if the user already has any pot entry, period, or goal,
 * which locks the home currency from being changed (N1).
 */
export async function isHomeCurrencyLocked(
  userId: string,
  conn: DbOrTx = db,
): Promise<boolean> {
  const [potRows, periodRows, goalRows] = await Promise.all([
    conn
      .select({ id: potEntry.id })
      .from(potEntry)
      .where(eq(potEntry.userId, userId))
      .limit(1),
    conn
      .select({ id: period.id })
      .from(period)
      .where(eq(period.userId, userId))
      .limit(1),
    conn
      .select({ userId: goal.userId })
      .from(goal)
      .where(eq(goal.userId, userId))
      .limit(1),
  ]);
  return potRows.length > 0 || periodRows.length > 0 || goalRows.length > 0;
}

export async function updateUserSettings(
  userId: string,
  patch: UserSettingsPatch,
): Promise<
  | {
      ok: true;
      settings: UserSettingsRow;
      clearedCustomRateAccounts: string[];
    }
  | { ok: false; status: number; code: string; error: string }
> {
  return db.transaction(async (tx) => {
    const existing = await lockUserSettingsTx(tx, userId);
    const nextHomeCurrency = patch.homeCurrency ?? existing.homeCurrency;
    const homeCurrencyChanged =
      patch.homeCurrency !== undefined &&
      patch.homeCurrency !== existing.homeCurrency;

    if (homeCurrencyChanged && (await isHomeCurrencyLocked(userId, tx))) {
      return {
        ok: false as const,
        status: 409,
        code: "HOME_CURRENCY_LOCKED",
        error:
          "Home currency cannot be changed once a savings pot entry, period, or goal exists",
      };
    }

    const updates: Partial<typeof userSettings.$inferInsert> = {};
    if (patch.homeCurrency !== undefined) {
      updates.homeCurrency = patch.homeCurrency;
    }
    if (patch.locale !== undefined) {
      updates.locale = patch.locale;
    }
    if (patch.timezone !== undefined) {
      updates.timezone = patch.timezone;
    }
    if (patch.hideAmounts !== undefined) {
      updates.hideAmounts = patch.hideAmounts;
    }
    if (patch.minimumMonthlySavingMinor !== undefined) {
      updates.minimumMonthlySavingMinor = patch.minimumMonthlySavingMinor;
    }
    if (patch.dismissedRecapWeek !== undefined) {
      if (patch.dismissedRecapWeek !== null) {
        const effectiveTz = patch.timezone ?? existing.timezone;
        const todayIso = getTodayInTimeZone(effectiveTz);
        if (!isCurrentOrPreviousIsoWeek(patch.dismissedRecapWeek, todayIso)) {
          return {
            ok: false as const,
            status: 400,
            code: "INVALID_RECAP_WEEK",
            error:
              "Recap dismissal must be for the current or previous ISO week",
          };
        }
      }
      updates.dismissedRecapWeek = patch.dismissedRecapWeek;
    }
    if (patch.lastCelebratedGoalMilestone !== undefined) {
      // O9: Milestone acknowledgements only move forward under the settings lock.
      const nextGoalMilestone = Math.max(
        existing.lastCelebratedGoalMilestone,
        patch.lastCelebratedGoalMilestone,
      );
      if (nextGoalMilestone !== existing.lastCelebratedGoalMilestone) {
        updates.lastCelebratedGoalMilestone = nextGoalMilestone;
      }
    }
    if (patch.lastCelebratedStreakMilestone !== undefined) {
      // O9: Milestone acknowledgements only move forward under the settings lock.
      const nextStreakMilestone = Math.max(
        existing.lastCelebratedStreakMilestone,
        patch.lastCelebratedStreakMilestone,
      );
      if (nextStreakMilestone !== existing.lastCelebratedStreakMilestone) {
        updates.lastCelebratedStreakMilestone = nextStreakMilestone;
      }
    }

    if (patch.activeCurrencies !== undefined) {
      const requestedSet = new Set(
        patch.activeCurrencies.map((c) => c.trim().toUpperCase()),
      );
      if (!requestedSet.has(nextHomeCurrency)) {
        return {
          ok: false as const,
          status: 409,
          code: "HOME_CURRENCY_REQUIRED",
          error: "Home currency must remain active",
        };
      }

      const locked = await getLockedCurrenciesForUser(userId, tx);
      const missingLocked = Array.from(locked).filter(
        (code) => !requestedSet.has(code),
      );
      if (missingLocked.length > 0) {
        return {
          ok: false as const,
          status: 409,
          code: "CURRENCY_IN_USE",
          error: `Cannot deactivate currencies in use: ${missingLocked.join(", ")}`,
        };
      }

      updates.activeCurrencies = normalizeActiveCurrencies(
        Array.from(requestedSet),
        nextHomeCurrency,
      );
    } else if (
      patch.homeCurrency !== undefined &&
      !existing.activeCurrencies.includes(patch.homeCurrency)
    ) {
      return {
        ok: false as const,
        status: 409,
        code: "HOME_CURRENCY_NOT_ACTIVE",
        error: "Home currency must be an active currency",
      };
    }

    let clearedCustomRateAccounts: string[] = [];
    if (homeCurrencyChanged) {
      const cleared = await tx
        .update(financialAccount)
        .set({ customRateToHome: null })
        .where(
          and(
            eq(financialAccount.userId, userId),
            isNotNull(financialAccount.customRateToHome),
          ),
        )
        .returning({ name: financialAccount.name });
      clearedCustomRateAccounts = cleared.map((r) => r.name);
    }

    if (Object.keys(updates).length === 0) {
      return {
        ok: true as const,
        settings: existing,
        clearedCustomRateAccounts,
      };
    }

    const [updated] = await tx
      .update(userSettings)
      .set(updates)
      .where(eq(userSettings.userId, userId))
      .returning();

    return {
      ok: true as const,
      settings: updated,
      clearedCustomRateAccounts,
    };
  });
}
