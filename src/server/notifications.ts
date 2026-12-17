import { and, asc, desc, eq, sql } from "drizzle-orm";
import { sendNotification } from "web-push";
import { getTodayInTimeZone } from "@/domain/dates";
import {
  isValidCheckInDate,
  MAX_PUSH_CONSECUTIVE_FAILURES,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  type DueNotification,
  type NotificationKind,
  type NotificationSettings,
} from "@/domain/notifications";
import enMessages from "../../messages/en.json";
import { db } from "./db";
import {
  dailyCheckIn,
  pushSubscription,
  userSettings,
  type PushSubscriptionRow,
  type UserSettingsRow,
} from "./db/schema";
import {
  getOrCreateUserSettings,
  lockUserSettingsTx,
  resolveEffectiveTimeZone,
} from "./users";

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PublicPushDevice {
  id: string;
  endpoint: string;
  userAgentLabel: string;
  createdAt: string;
  lastSuccessAt: string | null;
  failureCount: number;
}

export interface NotificationStateResponse {
  configured: boolean;
  vapidPublicKey: string | null;
  effectiveTimezone: string;
  settings: NotificationSettings;
  devices: PublicPushDevice[];
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  kind: NotificationKind | "test";
  dateIso?: string;
  actions?: Array<{ action: string; title: string }>;
}

export function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = process.env.VAPID_SUBJECT?.trim() ?? "";

  if (!publicKey || !privateKey || !subject) {
    return null;
  }
  if (!subject.startsWith("mailto:") && !subject.startsWith("https:")) {
    return null;
  }
  return { publicKey, privateKey, subject };
}

export function isPushConfigured(): boolean {
  return getVapidConfig() !== null;
}

export function extractNotificationSettings(
  row: UserSettingsRow,
): NotificationSettings {
  return {
    notifyCheckIn: row.notifyCheckIn,
    notifyCheckInTime: row.notifyCheckInTime,
    notifyBills: row.notifyBills,
    notifyBillsDaysBefore: row.notifyBillsDaysBefore,
    notifyCardDue: row.notifyCardDue,
    notifyWeeklyRecap: row.notifyWeeklyRecap,
    notifyWeeklyRecapTime: row.notifyWeeklyRecapTime,
  };
}

function toPublicDevice(row: PushSubscriptionRow): PublicPushDevice {
  return {
    id: row.id,
    endpoint: row.endpoint,
    userAgentLabel: row.userAgentLabel,
    createdAt: row.createdAt.toISOString(),
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    failureCount: row.failureCount,
  };
}

export async function listUserPushSubscriptions(
  userId: string,
): Promise<PushSubscriptionRow[]> {
  return db
    .select()
    .from(pushSubscription)
    .where(eq(pushSubscription.userId, userId))
    .orderBy(desc(pushSubscription.createdAt), asc(pushSubscription.id));
}

export async function getNotificationState(
  userId: string,
): Promise<NotificationStateResponse> {
  const [settingsRow, subs] = await Promise.all([
    getOrCreateUserSettings(userId),
    listUserPushSubscriptions(userId),
  ]);
  const vapid = getVapidConfig();

  return {
    configured: vapid !== null,
    vapidPublicKey: vapid?.publicKey ?? null,
    effectiveTimezone: resolveEffectiveTimeZone(settingsRow.timezone),
    settings: extractNotificationSettings(settingsRow),
    devices: subs.map(toPublicDevice),
  };
}

export async function updateNotificationSettings(
  userId: string,
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettings> {
  return db.transaction(async (tx) => {
    const existing = await lockUserSettingsTx(tx, userId);

    const updates: Partial<typeof userSettings.$inferInsert> = {};
    if (patch.notifyCheckIn !== undefined) {
      updates.notifyCheckIn = patch.notifyCheckIn;
    }
    if (patch.notifyCheckInTime !== undefined) {
      updates.notifyCheckInTime = patch.notifyCheckInTime;
    }
    if (patch.notifyBills !== undefined) {
      updates.notifyBills = patch.notifyBills;
    }
    if (patch.notifyBillsDaysBefore !== undefined) {
      updates.notifyBillsDaysBefore = patch.notifyBillsDaysBefore;
    }
    if (patch.notifyCardDue !== undefined) {
      updates.notifyCardDue = patch.notifyCardDue;
    }
    if (patch.notifyWeeklyRecap !== undefined) {
      updates.notifyWeeklyRecap = patch.notifyWeeklyRecap;
    }
    if (patch.notifyWeeklyRecapTime !== undefined) {
      updates.notifyWeeklyRecapTime = patch.notifyWeeklyRecapTime;
    }

    if (Object.keys(updates).length === 0) {
      return extractNotificationSettings(existing);
    }

    const [updated] = await tx
      .update(userSettings)
      .set(updates)
      .where(eq(userSettings.userId, userId))
      .returning();

    return extractNotificationSettings(updated);
  });
}

export interface UpsertPushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgentLabel?: string;
}

export async function upsertPushSubscription(
  userId: string,
  input: UpsertPushSubscriptionInput,
): Promise<
  | { ok: true; created: boolean; device: PublicPushDevice }
  | { ok: false; status: number; code: string; error: string }
> {
  const label = input.userAgentLabel?.trim() || "Browser";

  return db.transaction(async (tx) => {
    // Lock user_settings to serialize concurrent subscription count checks.
    await lockUserSettingsTx(tx, userId);

    const [existingByEndpoint] = await tx
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.endpoint, input.endpoint))
      .for("update");

    if (existingByEndpoint && existingByEndpoint.userId === userId) {
      const [updated] = await tx
        .update(pushSubscription)
        .set({
          p256dh: input.p256dh,
          auth: input.auth,
          userAgentLabel: label,
          failureCount: 0,
        })
        .where(eq(pushSubscription.id, existingByEndpoint.id))
        .returning();

      return {
        ok: true as const,
        created: false,
        device: toPublicDevice(updated),
      };
    }

    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(pushSubscription)
      .where(eq(pushSubscription.userId, userId));

    const currentCount = countRow?.count ?? 0;
    if (currentCount >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
      return {
        ok: false as const,
        status: 409,
        code: "SUBSCRIPTION_LIMIT_REACHED",
        error: `At most ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} push subscriptions are allowed per user`,
      };
    }

    if (existingByEndpoint) {
      // Endpoint existed for another user: move it to the current user.
      const [moved] = await tx
        .update(pushSubscription)
        .set({
          userId,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgentLabel: label,
          failureCount: 0,
          lastSuccessAt: null,
          createdAt: new Date(),
        })
        .where(eq(pushSubscription.id, existingByEndpoint.id))
        .returning();

      return {
        ok: true as const,
        created: true,
        device: toPublicDevice(moved),
      };
    }

    const [inserted] = await tx
      .insert(pushSubscription)
      .values({
        userId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgentLabel: label,
      })
      .returning();

    return {
      ok: true as const,
      created: true,
      device: toPublicDevice(inserted),
    };
  });
}

export async function deletePushSubscriptionByEndpoint(
  userId: string,
  endpoint: string,
): Promise<{ deleted: boolean }> {
  const deleted = await db
    .delete(pushSubscription)
    .where(
      and(
        eq(pushSubscription.userId, userId),
        eq(pushSubscription.endpoint, endpoint),
      ),
    )
    .returning({ id: pushSubscription.id });

  return { deleted: deleted.length > 0 };
}

export async function recordDailyCheckIn(
  userId: string,
  dateIso?: string,
): Promise<
  | { ok: true; created: boolean; occurredOn: string }
  | { ok: false; status: number; code: string; error: string }
> {
  const settings = await getOrCreateUserSettings(userId);
  const todayIso = getTodayInTimeZone(settings.timezone);
  const targetDate = dateIso ?? todayIso;

  if (!isValidCheckInDate(targetDate, todayIso)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_CHECK_IN_DATE",
      error: "Only today or yesterday can be marked as a no-spend day",
    };
  }

  const inserted = await db
    .insert(dailyCheckIn)
    .values({
      userId,
      occurredOn: targetDate,
    })
    .onConflictDoNothing({
      target: [dailyCheckIn.userId, dailyCheckIn.occurredOn],
    })
    .returning({ occurredOn: dailyCheckIn.occurredOn });

  return {
    ok: true,
    created: inserted.length > 0,
    occurredOn: targetDate,
  };
}

function fillTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in values ? String(values[key]) : "",
  );
}

/**
 * Formats a privacy-safe push payload from `messages/en.json`.
 * Never includes amounts, balances, or account numbers.
 */
export function buildPushPayload(
  notification: DueNotification,
): PushNotificationPayload {
  const m = enMessages.notifications;
  const tag = `${notification.kind}:${notification.dedupeKey}`;

  switch (notification.kind) {
    case "check_in":
      return {
        title: m.pushCheckInTitle,
        body: m.pushCheckInBody,
        tag,
        url: "/?quickEntry=1",
        kind: "check_in",
        dateIso: notification.params.dateIso,
        actions: [
          { action: "add_spending", title: m.pushActionAddSpending },
          { action: "nothing_today", title: m.pushActionNothingToday },
        ],
      };

    case "bill": {
      const { itemName, daysUntilDue, stage } = notification.params;
      if (stage === "due_day") {
        return {
          title: m.pushBillDueTitle,
          body: fillTemplate(m.pushBillDueBody, { name: itemName }),
          tag,
          url: "/plan",
          kind: "bill",
        };
      }
      const bodyTemplate =
        daysUntilDue === 1 ? m.pushBillAdvanceBodyOne : m.pushBillAdvanceBody;
      return {
        title: m.pushBillAdvanceTitle,
        body: fillTemplate(bodyTemplate, {
          name: itemName,
          days: daysUntilDue,
        }),
        tag,
        url: "/plan",
        kind: "bill",
      };
    }

    case "subscription": {
      const { itemName, daysUntilDue, stage } = notification.params;
      if (stage === "due_day") {
        return {
          title: m.pushSubscriptionDueTitle,
          body: fillTemplate(m.pushSubscriptionDueBody, { name: itemName }),
          tag,
          url: "/plan",
          kind: "subscription",
        };
      }
      const bodyTemplate =
        daysUntilDue === 1
          ? m.pushSubscriptionAdvanceBodyOne
          : m.pushSubscriptionAdvanceBody;
      return {
        title: m.pushSubscriptionAdvanceTitle,
        body: fillTemplate(bodyTemplate, {
          name: itemName,
          days: daysUntilDue,
        }),
        tag,
        url: "/plan",
        kind: "subscription",
      };
    }

    case "income": {
      const { itemName, daysUntilDue, stage } = notification.params;
      if (stage === "due_day") {
        return {
          title: m.pushIncomeDueTitle,
          body: fillTemplate(m.pushIncomeDueBody, { name: itemName }),
          tag,
          url: "/plan",
          kind: "income",
        };
      }
      const bodyTemplate =
        daysUntilDue === 1
          ? m.pushIncomeAdvanceBodyOne
          : m.pushIncomeAdvanceBody;
      return {
        title: m.pushIncomeAdvanceTitle,
        body: fillTemplate(bodyTemplate, {
          name: itemName,
          days: daysUntilDue,
        }),
        tag,
        url: "/plan",
        kind: "income",
      };
    }

    case "card_due": {
      const { accountName, daysUntilDue, stage } = notification.params;
      if (stage === "due_day") {
        return {
          title: m.pushCardDueTitle,
          body: fillTemplate(m.pushCardDueBody, { name: accountName }),
          tag,
          url: "/plan",
          kind: "card_due",
        };
      }
      const bodyTemplate =
        daysUntilDue === 1 ? m.pushCardAdvanceBodyOne : m.pushCardAdvanceBody;
      return {
        title: m.pushCardAdvanceTitle,
        body: fillTemplate(bodyTemplate, {
          name: accountName,
          days: daysUntilDue,
        }),
        tag,
        url: "/plan",
        kind: "card_due",
      };
    }

    case "certificate_expiry": {
      const { accountName, daysUntilDue } = notification.params;
      const bodyTemplate =
        daysUntilDue === 1 ? m.pushCertificateBody1 : m.pushCertificateBody14;
      return {
        title: m.pushCertificateTitle,
        body: fillTemplate(bodyTemplate, { name: accountName }),
        tag,
        url: "/more/accounts",
        kind: "certificate_expiry",
      };
    }

    case "weekly_recap":
      return {
        title: m.pushWeeklyRecapTitle,
        body: m.pushWeeklyRecapBody,
        tag,
        url: "/insights",
        kind: "weekly_recap",
      };
  }
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index]);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => runNext(),
  );
  await Promise.all(workers);
  return results;
}

export type PushSendOutcome = "sent" | "removed" | "failed";

/**
 * Sends a single encrypted Web Push message with timeout and failure tracking.
 * Logs errors without endpoint URL, keys, or payloads.
 */
export async function sendPushToSubscription(
  sub: PushSubscriptionRow,
  payload: PushNotificationPayload,
  vapidConfig: VapidConfig,
): Promise<PushSendOutcome> {
  try {
    await sendNotification(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      },
      JSON.stringify(payload),
      {
        vapidDetails: vapidConfig,
        timeout: 10_000,
        TTL: 43_200,
      },
    );

    await db
      .update(pushSubscription)
      .set({
        lastSuccessAt: new Date(),
        failureCount: 0,
      })
      .where(eq(pushSubscription.id, sub.id));

    return "sent";
  } catch (err: unknown) {
    const statusCode =
      typeof err === "object" &&
      err !== null &&
      "statusCode" in err &&
      typeof (err as { statusCode?: unknown }).statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : null;

    if (statusCode === 404 || statusCode === 410) {
      await db
        .delete(pushSubscription)
        .where(eq(pushSubscription.id, sub.id));
      console.warn(
        `[notifications] Removed expired push subscription ${sub.id} (HTTP ${statusCode})`,
      );
      return "removed";
    }

    const [updated] = await db
      .update(pushSubscription)
      .set({
        failureCount: sql`${pushSubscription.failureCount} + 1`,
      })
      .where(eq(pushSubscription.id, sub.id))
      .returning({ failureCount: pushSubscription.failureCount });

    if (updated && updated.failureCount >= MAX_PUSH_CONSECUTIVE_FAILURES) {
      await db
        .delete(pushSubscription)
        .where(eq(pushSubscription.id, sub.id));
      console.warn(
        `[notifications] Dropped push subscription ${sub.id} after ${updated.failureCount} consecutive failures`,
      );
      return "removed";
    }

    console.warn(
      `[notifications] Push delivery failed for subscription ${sub.id} (status=${statusCode ?? "network"})`,
    );
    return "failed";
  }
}

export async function sendTestNotification(userId: string): Promise<
  | { ok: true; sent: number; failed: number; removed: number }
  | { ok: false; status: number; error: string }
> {
  const vapid = getVapidConfig();
  if (!vapid) {
    return {
      ok: false,
      status: 503,
      error: "Push notifications are not configured on this server",
    };
  }

  const subs = await listUserPushSubscriptions(userId);
  if (subs.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "No subscribed devices found for this account",
    };
  }

  const payload: PushNotificationPayload = {
    title: enMessages.notifications.pushTestTitle,
    body: enMessages.notifications.pushTestBody,
    tag: `test:${Date.now()}`,
    url: "/more/notifications",
    kind: "test",
  };

  const outcomes = await runWithConcurrency(subs, 4, (sub) =>
    sendPushToSubscription(sub, payload, vapid),
  );

  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (const outcome of outcomes) {
    if (outcome === "sent") sent += 1;
    else if (outcome === "removed") removed += 1;
    else failed += 1;
  }

  return { ok: true, sent, failed, removed };
}
