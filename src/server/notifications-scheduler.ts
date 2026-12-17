import { and, asc, eq, gt, gte, isNull, lt, lte } from "drizzle-orm";
import { getIsoWeekBounds, getLocalDateTimeInTimeZone } from "@/domain/dates";
import { selectDueNotifications } from "@/domain/notifications";
import { db, getDbPool } from "./db";
import {
  catchUp,
  dailyCheckIn,
  notificationSentLog,
  pushSubscription,
  transaction,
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

const globalScheduler = globalThis as unknown as {
  notificationsSchedulerStarted?: boolean;
  notificationsSchedulerTimer?: ReturnType<typeof setInterval>;
  notificationsTickRunning?: boolean;
};

async function processUserNotifications(
  userId: string,
  now: Date,
  vapid: VapidConfig,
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
  const weekBounds = getIsoWeekBounds(todayIso);

  const [
    upcomingRes,
    txTodayRows,
    checkInTodayRows,
    txWeekRows,
    catchUpWeekRows,
    checkInWeekRows,
  ] = await Promise.all([
    listUpcoming(userId, settingsRow.homeCurrency, {
      days: 14,
      timeZone: settingsRow.timezone,
      activeCurrencies: settingsRow.activeCurrencies,
      cacheOnlyRates: true,
    }),
    db
      .select({ id: transaction.id })
      .from(transaction)
      .where(
        and(
          eq(transaction.userId, userId),
          isNull(transaction.deletedAt),
          eq(transaction.occurredOn, todayIso),
        ),
      )
      .limit(1),
    db
      .select({ occurredOn: dailyCheckIn.occurredOn })
      .from(dailyCheckIn)
      .where(
        and(
          eq(dailyCheckIn.userId, userId),
          eq(dailyCheckIn.occurredOn, todayIso),
        ),
      )
      .limit(1),
    db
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
      .limit(1),
    db
      .select({ id: catchUp.id })
      .from(catchUp)
      .where(
        and(
          eq(catchUp.userId, userId),
          gte(catchUp.occurredOn, weekBounds.mondayIso),
          lte(catchUp.occurredOn, todayIso),
        ),
      )
      .limit(1),
    db
      .select({ occurredOn: dailyCheckIn.occurredOn })
      .from(dailyCheckIn)
      .where(
        and(
          eq(dailyCheckIn.userId, userId),
          gte(dailyCheckIn.occurredOn, weekBounds.mondayIso),
          lte(dailyCheckIn.occurredOn, todayIso),
        ),
      )
      .limit(1),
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
    // At-most-once guarantee: insert into sent-log FIRST, send only if insert succeeded.
    const inserted = await db
      .insert(notificationSentLog)
      .values({
        userId,
        kind: due.kind,
        dedupeKey: due.dedupeKey,
        status: due.isLate ? "skipped_late" : "sent",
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

    if (due.isLate) {
      skippedLate += 1;
      continue;
    }

    if (cachedSubs === null) {
      cachedSubs = await listUserPushSubscriptions(userId);
    }
    if (cachedSubs.length === 0) {
      continue;
    }

    const payload = buildPushPayload(due);
    const outcomes = await runWithConcurrency(
      cachedSubs,
      SEND_CONCURRENCY,
      (sub) => sendPushToSubscription(sub, payload, vapid),
    );

    let anyRemoved = false;
    for (const outcome of outcomes) {
      if (outcome === "sent") sent += 1;
      else if (outcome === "removed") {
        removed += 1;
        anyRemoved = true;
      } else {
        failed += 1;
      }
    }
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
  const client = await getDbPool().connect();
  let lockAcquired = false;

  try {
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
      const batchRows = await db
        .selectDistinct({ userId: pushSubscription.userId })
        .from(pushSubscription)
        .where(
          cursorUserId ? gt(pushSubscription.userId, cursorUserId) : undefined,
        )
        .orderBy(asc(pushSubscription.userId))
        .limit(USER_BATCH_SIZE);

      if (batchRows.length === 0) {
        break;
      }

      for (const row of batchRows) {
        cursorUserId = row.userId;
        processedUsers += 1;
        try {
          const userStats = await processUserNotifications(
            row.userId,
            now,
            vapid,
          );
          sent += userStats.sent;
          skippedLate += userStats.skippedLate;
          failed += userStats.failed;
          removed += userStats.removed;
        } catch (err) {
          console.error(
            `[notifications] Scheduler failed for user ${row.userId}:`,
            err instanceof Error ? err.message : "unknown error",
          );
        }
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
      if (lockAcquired) {
        await client.query("SELECT pg_advisory_unlock($1, $2)", [
          SCHEDULER_ADVISORY_LOCK_KEY_1,
          SCHEDULER_ADVISORY_LOCK_KEY_2,
        ]);
      }
    } catch {
      // Connection teardown will release the session advisory lock automatically.
    } finally {
      client.release();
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
