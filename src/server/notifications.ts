import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getVapidHeaders, sendNotification } from "web-push";
import { getTodayInTimeZone } from "@/domain/dates";
import {
  canonicalizePushEndpoint,
  isValidCheckInDate,
  MAX_PUSH_CONSECUTIVE_FAILURES,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  type DueNotification,
  type NotificationKind,
  type NotificationSettings,
} from "@/domain/notifications";
import enMessages from "../../messages/en.json";
import { db } from "./db";
import { getPgErrorCode } from "./db/errors";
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
  userId: string;
  title: string;
  body: string;
  tag: string;
  url: string;
  kind: NotificationKind | "test";
  dateIso?: string;
  actions?: Array<{ action: string; title: string }>;
}

const TEST_NOTIFICATION_COOLDOWN_SECONDS = 30;

let cachedVapidEnvKey: string | null = null;
let cachedVapidResult: VapidConfig | null = null;

function validateVapidKeyPair(
  subject: string,
  publicKey: string,
  privateKey: string,
): boolean {
  let subjectUrl: URL;
  try {
    subjectUrl = new URL(subject);
  } catch {
    return false;
  }
  if (subjectUrl.protocol !== "mailto:" && subjectUrl.protocol !== "https:") {
    return false;
  }
  if (subjectUrl.protocol === "mailto:" && !subjectUrl.pathname.trim()) {
    return false;
  }
  if (subjectUrl.protocol === "https:" && !subjectUrl.hostname) {
    return false;
  }

  // Exercise web-push's own subject/key validation and JWT signing self-check.
  getVapidHeaders(
    "https://fcm.googleapis.com",
    subject,
    publicKey,
    privateKey,
    "aes128gcm",
  );

  // Verify that the public key matches the private key on prime256v1 (P-256).
  const privateBuf = Buffer.from(privateKey, "base64url");
  const publicBuf = Buffer.from(publicKey, "base64url");
  if (privateBuf.length !== 32 || publicBuf.length !== 65) {
    return false;
  }
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(privateBuf);
  const derivedPub = ecdh.getPublicKey();
  if (derivedPub.length !== publicBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derivedPub, publicBuf);
}

export function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = process.env.VAPID_SUBJECT?.trim() ?? "";
  const envKey = `${publicKey}\0${privateKey}\0${subject}`;

  if (cachedVapidEnvKey === envKey) {
    return cachedVapidResult;
  }

  cachedVapidEnvKey = envKey;

  if (!publicKey && !privateKey && !subject) {
    cachedVapidResult = null;
    return null;
  }

  if (!publicKey || !privateKey || !subject) {
    console.warn(
      "[notifications] Incomplete VAPID configuration; push notifications are disabled.",
    );
    cachedVapidResult = null;
    return null;
  }

  try {
    if (!validateVapidKeyPair(subject, publicKey, privateKey)) {
      console.warn(
        "[notifications] Invalid VAPID configuration; push notifications are disabled.",
      );
      cachedVapidResult = null;
      return null;
    }
  } catch {
    console.warn(
      "[notifications] Invalid VAPID configuration; push notifications are disabled.",
    );
    cachedVapidResult = null;
    return null;
  }

  cachedVapidResult = { publicKey, privateKey, subject };
  return cachedVapidResult;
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

const ENDPOINT_CONFLICT_RESPONSE = {
  ok: false as const,
  status: 409,
  code: "ENDPOINT_CONFLICT",
  error: "This push subscription cannot be registered",
};

export async function upsertPushSubscription(
  userId: string,
  input: UpsertPushSubscriptionInput,
): Promise<
  | { ok: true; created: boolean; device: PublicPushDevice }
  | { ok: false; status: number; code: string; error: string }
> {
  const canonicalEndpoint = canonicalizePushEndpoint(input.endpoint);
  if (!canonicalEndpoint) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ENDPOINT",
      error: "Push endpoint host is not supported",
    };
  }
  const label = input.userAgentLabel?.trim() || "Browser";

  try {
    return await db.transaction(async (tx) => {
      // Lock user_settings to serialize concurrent subscription cap enforcement.
      await lockUserSettingsTx(tx, userId);

      // Atomic insert-or-update scoped to this user:
      // - New endpoint -> inserts row (inserted = true)
      // - Same user's existing endpoint -> updates keys & resets failures (inserted = false)
      // - Another user's endpoint -> WHERE user_id = userId is false -> 0 rows returned, no error
      const [upserted] = await tx
        .insert(pushSubscription)
        .values({
          userId,
          endpoint: canonicalEndpoint,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgentLabel: label,
        })
        .onConflictDoUpdate({
          target: pushSubscription.endpoint,
          set: {
            p256dh: input.p256dh,
            auth: input.auth,
            userAgentLabel: label,
            failureCount: 0,
          },
          setWhere: eq(pushSubscription.userId, userId),
        })
        .returning({
          id: pushSubscription.id,
          userId: pushSubscription.userId,
          endpoint: pushSubscription.endpoint,
          p256dh: pushSubscription.p256dh,
          auth: pushSubscription.auth,
          userAgentLabel: pushSubscription.userAgentLabel,
          createdAt: pushSubscription.createdAt,
          lastSuccessAt: pushSubscription.lastSuccessAt,
          failureCount: pushSubscription.failureCount,
          inserted: sql<boolean>`(xmax = 0)`,
        });

      if (!upserted) {
        return ENDPOINT_CONFLICT_RESPONSE;
      }

      if (upserted.inserted) {
        // Enforce 10-device cap by evicting the oldest last-success device(s),
        // never the newly registered current one.
        const allUserSubs = await tx
          .select({ id: pushSubscription.id })
          .from(pushSubscription)
          .where(
            and(
              eq(pushSubscription.userId, userId),
              ne(pushSubscription.id, upserted.id),
            ),
          )
          .orderBy(
            sql`${pushSubscription.lastSuccessAt} ASC NULLS FIRST`,
            asc(pushSubscription.createdAt),
            asc(pushSubscription.id),
          );

        const maxOthers = MAX_PUSH_SUBSCRIPTIONS_PER_USER - 1;
        if (allUserSubs.length > maxOthers) {
          const idsToEvict = allUserSubs
            .slice(0, allUserSubs.length - maxOthers)
            .map((r) => r.id);
          await tx
            .delete(pushSubscription)
            .where(
              and(
                eq(pushSubscription.userId, userId),
                inArray(pushSubscription.id, idsToEvict),
              ),
            );
        }
      }

      return {
        ok: true as const,
        created: upserted.inserted,
        device: toPublicDevice(upserted),
      };
    });
  } catch (err: unknown) {
    if (getPgErrorCode(err) === "23505") {
      return ENDPOINT_CONFLICT_RESPONSE;
    }
    throw new Error("Failed to save push subscription");
  }
}

export async function deletePushSubscriptionById(
  userId: string,
  id: string,
): Promise<{ deleted: boolean }> {
  const deleted = await db
    .delete(pushSubscription)
    .where(
      and(eq(pushSubscription.userId, userId), eq(pushSubscription.id, id)),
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
  userId: string,
): PushNotificationPayload {
  const m = enMessages.notifications;
  const tag = `${notification.kind}:${notification.dedupeKey}`;

  switch (notification.kind) {
    case "check_in":
      return {
        userId,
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
          userId,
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
        userId,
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
          userId,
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
        userId,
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
          userId,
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
        userId,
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
          userId,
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
        userId,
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
        userId,
        title: m.pushCertificateTitle,
        body: fillTemplate(bodyTemplate, { name: accountName }),
        tag,
        url: "/more/accounts",
        kind: "certificate_expiry",
      };
    }

    case "weekly_recap":
      return {
        userId,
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
      const deleted = await db
        .delete(pushSubscription)
        .where(
          and(
            eq(pushSubscription.id, sub.id),
            eq(pushSubscription.p256dh, sub.p256dh),
            eq(pushSubscription.auth, sub.auth),
          ),
        )
        .returning({ id: pushSubscription.id });
      if (deleted.length > 0) {
        console.warn(
          `[notifications] Removed expired push subscription ${sub.id} (HTTP ${statusCode})`,
        );
        return "removed";
      }
      return "failed";
    }

    // Single conditional statement: delete if this failure reaches the threshold,
    // otherwise increment failure_count, only while the subscription keys match.
    const failureResult = await db.execute(sql`
      WITH deleted AS (
        DELETE FROM push_subscriptions
        WHERE id = ${sub.id}
          AND p256dh = ${sub.p256dh}
          AND auth = ${sub.auth}
          AND failure_count + 1 >= ${MAX_PUSH_CONSECUTIVE_FAILURES}
        RETURNING id
      ),
      updated AS (
        UPDATE push_subscriptions
        SET failure_count = failure_count + 1
        WHERE id = ${sub.id}
          AND p256dh = ${sub.p256dh}
          AND auth = ${sub.auth}
          AND failure_count + 1 < ${MAX_PUSH_CONSECUTIVE_FAILURES}
          AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURNING failure_count
      )
      SELECT
        (SELECT count(*)::int FROM deleted) AS deleted_count,
        (SELECT failure_count FROM updated LIMIT 1) AS failure_count
    `);
    const row = failureResult.rows[0] as
      | { deleted_count?: number; failure_count?: number | null }
      | undefined;

    if (row && Number(row.deleted_count) > 0) {
      console.warn(
        `[notifications] Dropped push subscription ${sub.id} after ${MAX_PUSH_CONSECUTIVE_FAILURES} consecutive failures`,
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
  | {
      ok: true;
      sent: number;
      failed: number;
      removed: number;
      removedDeviceIds: string[];
    }
  | { ok: false; status: number; error: string; retryAfterSeconds?: number }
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

  await getOrCreateUserSettings(userId);
  const now = new Date();
  const cutoff = new Date(
    now.getTime() - TEST_NOTIFICATION_COOLDOWN_SECONDS * 1000,
  );
  const [claimed] = await db
    .update(userSettings)
    .set({ lastTestNotificationAt: now })
    .where(
      and(
        eq(userSettings.userId, userId),
        or(
          isNull(userSettings.lastTestNotificationAt),
          lte(userSettings.lastTestNotificationAt, cutoff),
        ),
      ),
    )
    .returning({ lastTestNotificationAt: userSettings.lastTestNotificationAt });

  if (!claimed) {
    const [current] = await db
      .select({ lastTestNotificationAt: userSettings.lastTestNotificationAt })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    const elapsedMs = current?.lastTestNotificationAt
      ? Date.now() - current.lastTestNotificationAt.getTime()
      : 0;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((TEST_NOTIFICATION_COOLDOWN_SECONDS * 1000 - elapsedMs) / 1000),
    );
    return {
      ok: false,
      status: 429,
      retryAfterSeconds,
      error: `Please wait ${retryAfterSeconds} seconds before sending another test notification`,
    };
  }

  const payload: PushNotificationPayload = {
    userId,
    title: enMessages.notifications.pushTestTitle,
    body: enMessages.notifications.pushTestBody,
    tag: `test:${Date.now()}`,
    url: "/more/notifications",
    kind: "test",
  };

  const outcomes = await runWithConcurrency(subs, 4, async (sub) => ({
    id: sub.id,
    outcome: await sendPushToSubscription(sub, payload, vapid),
  }));

  let sent = 0;
  let failed = 0;
  let removed = 0;
  const removedDeviceIds: string[] = [];
  for (const entry of outcomes) {
    if (entry.outcome === "sent") sent += 1;
    else if (entry.outcome === "removed") {
      removed += 1;
      removedDeviceIds.push(entry.id);
    } else {
      failed += 1;
    }
  }

  return { ok: true, sent, failed, removed, removedDeviceIds };
}
