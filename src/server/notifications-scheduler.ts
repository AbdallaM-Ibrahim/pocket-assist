import { and, asc, eq, exists, gt, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import {
  addCalendarDays,
  getIsoWeekBounds,
  getLocalDateTimeInTimeZone,
  getTodayInTimeZone,
  parseLocalTimeToMinutes,
  resolveLocalDateTimeToInstant,
} from "@/domain/dates";
import {
  DEFAULT_CHECK_IN_TIME,
  DEFAULT_WEEKLY_RECAP_TIME,
  REMINDER_DUE_MINUTES_OF_DAY,
  selectDueNotifications,
  shouldSkipCheckInForLiveDate,
  type DueNotification,
} from "@/domain/notifications";
import { db, getDbPool } from "./db";
import {
  catchUp,
  dailyCheckIn,
  financialAccount,
  notificationSentLog,
  pushSubscription,
  transaction,
  userSettings,
} from "./db/schema";
import {
  buildPushPayload,
  extractNotificationSettings,
  getVapidConfig,
  listUserPushSubscriptions,
  runWithConcurrency,
  sendPushToSubscription,
  type VapidConfig,
} from "./notifications";
import { listUpcoming } from "./recurring";
import { getOrCreateUserSettings } from "./users";

const TICK_INTERVAL_MS = 5 * 60 * 1000;
const USER_BATCH_SIZE = 50;
const USER_CONCURRENCY = 4;
const SEND_CONCURRENCY = 4;
const SENT_LOG_RETENTION_DAYS = 90;

// Fixed 2-int PostgreSQL session advisory lock key for the notifications scheduler.
export const SCHEDULER_ADVISORY_LOCK_KEY_1 = 728194;
export const SCHEDULER_ADVISORY_LOCK_KEY_2 = 1;

export interface SchedulerTickResult {
  skipped?: "not_configured" | "already_running" | "locked";
  processedUsers: number;
  sent: number;
  skippedLate: number;
  failed: number;
  removed: number;
  prunedLogRows: number;
}

export interface SchedulerPoolLike {
  connect(): Promise<Pick<PoolClient, "query" | "release">>;
}

const globalScheduler = globalThis as unknown as {
  notificationsSchedulerStarted?: boolean;
  notificationsSchedulerTimer?: ReturnType<typeof setInterval>;
  notificationsTickRunning?: boolean;
};

/**
 * Re-reads the underlying occurrence in one cheap query right before claiming
 * the notification in `notification_sent_log`. Returns false if the occurrence
 * is no longer due (confirmed, skipped, deactivated, archived, or paid off).
 */
async function revalidateDueOccurrence(
  userId: string,
  due: DueNotification,
): Promise<boolean> {
  switch (due.kind) {
    case "bill":
    case "subscription":
    case "income": {
      const res = await db.execute(sql`
        SELECT 1
        FROM recurring_items ri
        WHERE ri.user_id = ${userId}
          AND ri.id = ${due.params.recurringItemId}
          AND ri.active = true
          AND ri.next_due_date = ${due.params.dueDate}
          AND NOT EXISTS (
            SELECT 1
            FROM transactions t
            WHERE t.user_id = ${userId}
              AND t.recurring_item_id = ri.id
              AND t.recurring_occurrence_date = ${due.params.dueDate}
              AND t.deleted_at IS NULL
          )
        LIMIT 1
      `);
      return res.rows.length > 0;
    }

    case "certificate_expiry": {
      const [acc] = await db
        .select({ id: financialAccount.id })
        .from(financialAccount)
        .where(
          and(
            eq(financialAccount.userId, userId),
            eq(financialAccount.id, due.params.accountId),
            eq(financialAccount.type, "credit"),
            eq(financialAccount.archived, false),
            eq(financialAccount.certificateEndDate, due.params.endDate),
          ),
        )
        .limit(1);
      return Boolean(acc);
    }

    case "card_due": {
      const res = await db.execute(sql`
        SELECT
          (
            fa.opening_balance_minor::numeric + COALESCE((
              SELECT SUM(
                CASE
                  WHEN t.account_id = fa.id AND t.type IN ('expense', 'transfer', 'adjustment') THEN t.amount_minor::numeric
                  WHEN t.account_id = fa.id AND t.type = 'income' THEN -t.amount_minor::numeric
                  WHEN t.destination_account_id = fa.id AND t.type = 'transfer' THEN -COALESCE(t.destination_amount_minor, t.amount_minor)::numeric
                  ELSE 0::numeric
                END
              )
              FROM transactions t
              WHERE t.user_id = ${userId}
                AND t.deleted_at IS NULL
                AND (t.account_id = fa.id OR t.destination_account_id = fa.id)
            ), 0::numeric)
          ) > 0 AS still_owed
        FROM financial_accounts fa
        WHERE fa.user_id = ${userId}
          AND fa.id = ${due.params.accountId}
          AND fa.type = 'credit'
          AND fa.archived = false
        LIMIT 1
      `);
      const row = res.rows[0] as { still_owed?: boolean } | undefined;
      return Boolean(row?.still_owed);
    }

    case "check_in": {
      const res = await db.execute(sql`
        SELECT
          NOT EXISTS (
            SELECT 1 FROM transactions t
            WHERE t.user_id = ${userId}
              AND t.deleted_at IS NULL
              AND t.occurred_on = ${due.params.dateIso}
          )
          AND NOT EXISTS (
            SELECT 1 FROM daily_check_ins dc
            WHERE dc.user_id = ${userId}
              AND dc.occurred_on = ${due.params.dateIso}
          ) AS still_needed
      `);
      const row = res.rows[0] as { still_needed?: boolean } | undefined;
      return Boolean(row?.still_needed);
    }

    case "weekly_recap":
      return true;
  }
}

async function processUserNotifications(
  userId: string,
  now: Date,
  vapid: VapidConfig,
  getLiveNow: () => Date,
): Promise<{
  sent: number;
  skippedLate: number;
  failed: number;
  removed: number;
}> {
  const settingsRow = await getOrCreateUserSettings(userId);
  const settings = extractNotificationSettings(settingsRow);
  const localDateTime = getLocalDateTimeInTimeZone(now, settingsRow.timezone);
  const todayIso = localDateTime.dateIso;
  const nowMs = localDateTime.instant.getTime();

  // C6: Only load the data needed for kinds that are switched on AND can be due now.
  const reminderScheduledMs = resolveLocalDateTimeToInstant(
    todayIso,
    REMINDER_DUE_MINUTES_OF_DAY,
    localDateTime.timeZone,
  ).getTime();
  const needUpcoming =
    (settings.notifyBills || settings.notifyCardDue) &&
    nowMs >= reminderScheduledMs;

  const checkInMinutes =
    parseLocalTimeToMinutes(settings.notifyCheckInTime) ??
    parseLocalTimeToMinutes(DEFAULT_CHECK_IN_TIME)!;
  const checkInScheduledMs = resolveLocalDateTimeToInstant(
    todayIso,
    checkInMinutes,
    localDateTime.timeZone,
  ).getTime();
  const needTodayActivity =
    settings.notifyCheckIn && nowMs >= checkInScheduledMs;

  let needWeekActivity = false;
  if (
    settings.notifyWeeklyRecap &&
    (localDateTime.isoWeekday === 5 || localDateTime.isoWeekday === 6)
  ) {
    const recapMinutes =
      parseLocalTimeToMinutes(settings.notifyWeeklyRecapTime) ??
      parseLocalTimeToMinutes(DEFAULT_WEEKLY_RECAP_TIME)!;
    const fridayIso =
      localDateTime.isoWeekday === 5
        ? todayIso
        : addCalendarDays(todayIso, -1);
    const recapScheduledMs = resolveLocalDateTimeToInstant(
      fridayIso,
      recapMinutes,
      localDateTime.timeZone,
    ).getTime();
    needWeekActivity = nowMs >= recapScheduledMs;
  }

  if (!needUpcoming && !needTodayActivity && !needWeekActivity) {
    return { sent: 0, skippedLate: 0, failed: 0, removed: 0 };
  }

  const weekBounds = needWeekActivity ? getIsoWeekBounds(todayIso) : null;

  const [
    upcomingRes,
    txTodayRows,
    checkInTodayRows,
    txWeekRows,
    catchUpWeekRows,
    checkInWeekRows,
  ] = await Promise.all([
    needUpcoming
      ? listUpcoming(userId, settingsRow.homeCurrency, {
          days: 14,
          timeZone: settingsRow.timezone,
          activeCurrencies: settingsRow.activeCurrencies,
          cacheOnlyRates: true,
          now,
        })
      : Promise.resolve({ todayIso, items: [] }),
    needTodayActivity
      ? db
          .select({ id: transaction.id })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              eq(transaction.occurredOn, todayIso),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    needTodayActivity
      ? db
          .select({ occurredOn: dailyCheckIn.occurredOn })
          .from(dailyCheckIn)
          .where(
            and(
              eq(dailyCheckIn.userId, userId),
              eq(dailyCheckIn.occurredOn, todayIso),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    needWeekActivity && weekBounds
      ? db
          .select({ id: transaction.id })
          .from(transaction)
          .where(
            and(
              eq(transaction.userId, userId),
              isNull(transaction.deletedAt),
              gte(transaction.occurredOn, weekBounds.mondayIso),
              lte(transaction.occurredOn, todayIso),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    needWeekActivity && weekBounds
      ? db
          .select({ id: catchUp.id })
          .from(catchUp)
          .where(
            and(
              eq(catchUp.userId, userId),
              gte(catchUp.occurredOn, weekBounds.mondayIso),
              lte(catchUp.occurredOn, todayIso),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    needWeekActivity && weekBounds
      ? db
          .select({ occurredOn: dailyCheckIn.occurredOn })
          .from(dailyCheckIn)
          .where(
            and(
              eq(dailyCheckIn.userId, userId),
              gte(dailyCheckIn.occurredOn, weekBounds.mondayIso),
              lte(dailyCheckIn.occurredOn, todayIso),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const dueList = selectDueNotifications({
    localDateTime,
    settings,
    upcomingItems: upcomingRes.items,
    todayActivity: {
      hasTransaction: txTodayRows.length > 0,
      hasCheckIn: checkInTodayRows.length > 0,
    },
    hasActivityThisWeek:
      txWeekRows.length > 0 ||
      catchUpWeekRows.length > 0 ||
      checkInWeekRows.length > 0,
  });

  if (dueList.length === 0) {
    return { sent: 0, skippedLate: 0, failed: 0, removed: 0 };
  }

  let sent = 0;
  let skippedLate = 0;
  let failed = 0;
  let removed = 0;
  let cachedSubs: Awaited<ReturnType<typeof listUserPushSubscriptions>> | null =
    null;

  for (const due of dueList) {
    // C2: Immediately before claiming a check-in, recompute live local date.
    let effectiveSkippedLate = due.isLate;
    if (due.kind === "check_in" && !effectiveSkippedLate) {
      const liveTodayIso = getTodayInTimeZone(
        settingsRow.timezone,
        getLiveNow(),
      );
      if (shouldSkipCheckInForLiveDate(due.params.dateIso, liveTodayIso)) {
        effectiveSkippedLate = true;
      }
    }

    // C4: Revalidate the underlying occurrence before claiming (unless already skipped_late).
    if (!effectiveSkippedLate) {
      const stillValid = await revalidateDueOccurrence(userId, due);
      if (!stillValid) {
        continue;
      }
    }

    // C5: At-most-once guarantee: insert into sent-log as "claimed" (or "skipped_late") FIRST.
    const inserted = await db
      .insert(notificationSentLog)
      .values({
        userId,
        kind: due.kind,
        dedupeKey: due.dedupeKey,
        status: effectiveSkippedLate ? "skipped_late" : "claimed",
      })
      .onConflictDoNothing({
        target: [
          notificationSentLog.userId,
          notificationSentLog.kind,
          notificationSentLog.dedupeKey,
        ],
      })
      .returning({ id: notificationSentLog.id });

    if (inserted.length === 0) {
      continue;
    }

    const logId = inserted[0].id;

    if (effectiveSkippedLate) {
      skippedLate += 1;
      continue;
    }

    if (cachedSubs === null) {
      cachedSubs = await listUserPushSubscriptions(userId);
    }
    if (cachedSubs.length === 0) {
      await db
        .update(notificationSentLog)
        .set({ status: "failed" })
        .where(eq(notificationSentLog.id, logId));
      continue;
    }

    const payload = buildPushPayload(due, userId);
    const outcomes = await runWithConcurrency(
      cachedSubs,
      SEND_CONCURRENCY,
      (sub) => sendPushToSubscription(sub, payload, vapid),
    );

    let sentForDue = 0;
    let anyRemoved = false;
    for (const outcome of outcomes) {
      if (outcome === "sent") {
        sent += 1;
        sentForDue += 1;
      } else if (outcome === "removed") {
        removed += 1;
        anyRemoved = true;
      } else {
        failed += 1;
      }
    }

    await db
      .update(notificationSentLog)
      .set({ status: sentForDue > 0 ? "sent" : "failed" })
      .where(eq(notificationSentLog.id, logId));

    if (anyRemoved) {
      cachedSubs = await listUserPushSubscriptions(userId);
    }
  }

  return { sent, skippedLate, failed, removed };
}

/**
 * Executes one scheduler tick under a PostgreSQL session advisory lock.
 * Safe to invoke directly in tests or external triggers.
 */
export async function runNotificationSchedulerTick(options?: {
  now?: Date;
  getLiveNow?: () => Date;
  pool?: SchedulerPoolLike;
}): Promise<SchedulerTickResult> {
  const vapid = getVapidConfig();
  if (!vapid) {
    return {
      skipped: "not_configured",
      processedUsers: 0,
      sent: 0,
      skippedLate: 0,
      failed: 0,
      removed: 0,
      prunedLogRows: 0,
    };
  }

  if (globalScheduler.notificationsTickRunning) {
    return {
      skipped: "already_running",
      processedUsers: 0,
      sent: 0,
      skippedLate: 0,
      failed: 0,
      removed: 0,
      prunedLogRows: 0,
    };
  }

  globalScheduler.notificationsTickRunning = true;
  const pool = options?.pool ?? getDbPool();
  let client: Pick<PoolClient, "query" | "release"> | null = null;
  let lockAcquired = false;
  let releaseError: Error | undefined;

  try {
    client = await pool.connect();

    const lockRes = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1, $2) AS locked",
      [SCHEDULER_ADVISORY_LOCK_KEY_1, SCHEDULER_ADVISORY_LOCK_KEY_2],
    );
    lockAcquired = Boolean(lockRes.rows[0]?.locked);

    if (!lockAcquired) {
      return {
        skipped: "locked",
        processedUsers: 0,
        sent: 0,
        skippedLate: 0,
        failed: 0,
        removed: 0,
        prunedLogRows: 0,
      };
    }

    const now = options?.now ?? new Date();
    const getLiveNow =
      options?.getLiveNow ?? (options?.now ? () => now : () => new Date());
    const pruneBefore = new Date(
      now.getTime() - SENT_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    const prunedRows = await db
      .delete(notificationSentLog)
      .where(lt(notificationSentLog.createdAt, pruneBefore))
      .returning({ id: notificationSentLog.id });

    let processedUsers = 0;
    let sent = 0;
    let skippedLate = 0;
    let failed = 0;
    let removed = 0;
    let cursorUserId: string | null = null;

    while (true) {
      // C6: Select only users who have at least one push subscription AND at least one kind enabled.
      const batchRows = await db
        .select({ userId: userSettings.userId })
        .from(userSettings)
        .where(
          and(
            cursorUserId ? gt(userSettings.userId, cursorUserId) : undefined,
            or(
              eq(userSettings.notifyCheckIn, true),
              eq(userSettings.notifyBills, true),
              eq(userSettings.notifyCardDue, true),
              eq(userSettings.notifyWeeklyRecap, true),
            ),
            exists(
              db
                .select({ id: pushSubscription.id })
                .from(pushSubscription)
                .where(eq(pushSubscription.userId, userSettings.userId)),
            ),
          ),
        )
        .orderBy(asc(userSettings.userId))
        .limit(USER_BATCH_SIZE);

      if (batchRows.length === 0) {
        break;
      }

      cursorUserId = batchRows[batchRows.length - 1].userId;

      const batchResults = await runWithConcurrency(
        batchRows,
        USER_CONCURRENCY,
        async (row) => {
          try {
            return await processUserNotifications(
              row.userId,
              now,
              vapid,
              getLiveNow,
            );
          } catch (err) {
            console.error(
              `[notifications] Scheduler failed for user ${row.userId}:`,
              err instanceof Error ? err.message : "unknown error",
            );
            return { sent: 0, skippedLate: 0, failed: 0, removed: 0 };
          }
        },
      );

      processedUsers += batchRows.length;
      for (const userStats of batchResults) {
        sent += userStats.sent;
        skippedLate += userStats.skippedLate;
        failed += userStats.failed;
        removed += userStats.removed;
      }

      if (batchRows.length < USER_BATCH_SIZE) {
        break;
      }
    }

    return {
      processedUsers,
      sent,
      skippedLate,
      failed,
      removed,
      prunedLogRows: prunedRows.length,
    };
  } finally {
    try {
      if (client && lockAcquired) {
        await client.query("SELECT pg_advisory_unlock($1, $2)", [
          SCHEDULER_ADVISORY_LOCK_KEY_1,
          SCHEDULER_ADVISORY_LOCK_KEY_2,
        ]);
      }
    } catch (unlockErr) {
      releaseError =
        unlockErr instanceof Error ? unlockErr : new Error(String(unlockErr));
    } finally {
      if (client) {
        client.release(releaseError);
      }
      globalScheduler.notificationsTickRunning = false;
    }
  }
}

export function startNotificationScheduler(): void {
  if (globalScheduler.notificationsSchedulerStarted) {
    return;
  }
  if (process.env.NOTIFICATIONS_SCHEDULER?.trim().toLowerCase() === "off") {
    return;
  }
  if (
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.VITEST) ||
    process.env.NEXT_PHASE === "phase-production-build"
  ) {
    return;
  }
  if (!getVapidConfig()) {
    return;
  }

  globalScheduler.notificationsSchedulerStarted = true;
  const timer = setInterval(() => {
    void runNotificationSchedulerTick().catch((err) => {
      console.error(
        "[notifications] Scheduler tick error:",
        err instanceof Error ? err.message : "unknown error",
      );
    });
  }, TICK_INTERVAL_MS);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
  globalScheduler.notificationsSchedulerTimer = timer;
}
