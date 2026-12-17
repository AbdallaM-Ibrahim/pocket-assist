import { z } from "zod";
import {
  addCalendarDays,
  diffCalendarDays,
  isValidIsoDate,
  localTimeSchema,
  parseLocalTimeToMinutes,
  resolveLocalDateTimeToInstant,
  type LocalDateTime,
} from "./dates";
import type { UpcomingItem } from "./recurring";

/**
 * Single source of truth for allowed Web Push service hosts.
 * Leading "*." matches one or more valid subdomain labels (never the bare suffix).
 */
export const ALLOWED_PUSH_ENDPOINT_HOSTS = [
  "fcm.googleapis.com",
  "*.push.services.mozilla.com",
  "*.push.apple.com",
  "*.notify.windows.com",
] as const;

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
export const MAX_PUSH_P256DH_LENGTH = 256;
export const MAX_PUSH_AUTH_LENGTH = 128;
export const MAX_PUSH_USER_AGENT_LABEL_LENGTH = 120;
export const MAX_PUSH_CONSECUTIVE_FAILURES = 5;

export const MIN_BILLS_DAYS_BEFORE = 0;
export const MAX_BILLS_DAYS_BEFORE = 14;
export const DEFAULT_CHECK_IN_TIME = "21:00";
export const DEFAULT_WEEKLY_RECAP_TIME = "18:00";
export const DEFAULT_BILLS_DAYS_BEFORE = 3;

/** Morning local hour (09:00) when date-based reminders become due. */
export const REMINDER_DUE_MINUTES_OF_DAY = 9 * 60;
/** Notifications missed by more than 12 hours are recorded as skipped, not sent late. */
export const MAX_NOTIFICATION_LATENESS_MINUTES = 12 * 60;
/** Evening local hour (18:00) from which Home offers the one-tap "Nothing today" card. */
export const HOME_EVENING_PROMPT_MINUTES = 18 * 60;

export const CERTIFICATE_REMINDER_STAGES = [
  { daysBefore: 14, stage: "14d" },
  { daysBefore: 1, stage: "1d" },
] as const;

export type NotificationKind =
  | "check_in"
  | "bill"
  | "subscription"
  | "income"
  | "card_due"
  | "certificate_expiry"
  | "weekly_recap";

export interface NotificationSettings {
  notifyCheckIn: boolean;
  notifyCheckInTime: string;
  notifyBills: boolean;
  notifyBillsDaysBefore: number;
  notifyCardDue: boolean;
  notifyWeeklyRecap: boolean;
  notifyWeeklyRecapTime: string;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  notifyCheckIn: true,
  notifyCheckInTime: DEFAULT_CHECK_IN_TIME,
  notifyBills: true,
  notifyBillsDaysBefore: DEFAULT_BILLS_DAYS_BEFORE,
  notifyCardDue: true,
  notifyWeeklyRecap: true,
  notifyWeeklyRecapTime: DEFAULT_WEEKLY_RECAP_TIME,
};

export interface DueNotificationBase {
  kind: NotificationKind;
  dedupeKey: string;
  isLate: boolean;
  minutesLate: number;
}

export interface DueCheckInNotification extends DueNotificationBase {
  kind: "check_in";
  params: {
    dateIso: string;
  };
}

export interface DueRecurringNotification extends DueNotificationBase {
  kind: "bill" | "subscription" | "income";
  params: {
    recurringItemId: string;
    itemName: string;
    dueDate: string;
    daysUntilDue: number;
    stage: "advance" | "due_day";
  };
}

export interface DueCardPaymentNotification extends DueNotificationBase {
  kind: "card_due";
  params: {
    accountId: string;
    accountName: string;
    dueDate: string;
    daysUntilDue: number;
    stage: "advance" | "due_day";
  };
}

export interface DueCertificateExpiryNotification extends DueNotificationBase {
  kind: "certificate_expiry";
  params: {
    accountId: string;
    accountName: string;
    endDate: string;
    daysUntilDue: 14 | 1;
    stage: "14d" | "1d";
  };
}

export interface DueWeeklyRecapNotification extends DueNotificationBase {
  kind: "weekly_recap";
  params: {
    weekKey: string;
  };
}

export type DueNotification =
  | DueCheckInNotification
  | DueRecurringNotification
  | DueCardPaymentNotification
  | DueCertificateExpiryNotification
  | DueWeeklyRecapNotification;

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function matchesAllowedPushHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host.length === 0 ||
    host.endsWith(".") ||
    host === "localhost" ||
    host.includes(":") ||
    host.startsWith("[") ||
    IPV4_PATTERN.test(host)
  ) {
    return false;
  }

  for (const pattern of ALLOWED_PUSH_ENDPOINT_HOSTS) {
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // includes leading dot
      if (!host.endsWith(suffix)) {
        continue;
      }
      const prefix = host.slice(0, host.length - suffix.length);
      if (prefix.length === 0) {
        continue;
      }
      const labels = prefix.split(".");
      if (labels.every((label) => DNS_LABEL_PATTERN.test(label))) {
        return true;
      }
    } else if (host === pattern) {
      return true;
    }
  }

  return false;
}

/**
 * Canonicalizes and validates a browser-supplied Web Push endpoint:
 * - Parses with URL
 * - Requires https: scheme
 * - Rejects embedded credentials (including empty userinfo like https://@host/...)
 * - Rejects non-default ports (default :443 is normalized away by URL)
 * - Rejects fragments (including bare #)
 * - Rejects trailing-dot hosts and any host outside the allowlist
 * Returns the normalized URL href, or null if invalid.
 */
export function canonicalizePushEndpoint(rawUrl: string): string | null {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > MAX_PUSH_ENDPOINT_LENGTH
  ) {
    return null;
  }
  if (/[\s\u0000-\u001f]/.test(rawUrl)) {
    return null;
  }
  if (rawUrl.includes("#")) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  // Also reject empty credentials syntax such as https://@host/path or https://:@host/path
  const afterScheme = rawUrl.slice("https://".length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority =
    authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes("@")) {
    return null;
  }
  if (parsed.port !== "") {
    return null;
  }
  if (parsed.hash !== "") {
    return null;
  }
  if (!parsed.pathname || parsed.pathname === "/") {
    return null;
  }
  if (!matchesAllowedPushHost(parsed.hostname)) {
    return null;
  }

  const normalized = parsed.href;
  if (normalized.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return null;
  }
  return normalized;
}

/**
 * Validates that a browser-supplied Web Push endpoint is an HTTPS URL with no
 * embedded credentials, no non-default port, no fragment, and a host on the allowlist.
 */
export function isAllowedPushEndpoint(rawUrl: string): boolean {
  return canonicalizePushEndpoint(rawUrl) !== null;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

export const pushEndpointSchema = z
  .string()
  .min(1, "Push endpoint is required")
  .max(MAX_PUSH_ENDPOINT_LENGTH, "Push endpoint is too long")
  .transform((val, ctx) => {
    const canonical = canonicalizePushEndpoint(val);
    if (!canonical) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Push endpoint host is not supported",
      });
      return z.NEVER;
    }
    return canonical;
  });

export const createPushSubscriptionSchema = z
  .object({
    endpoint: pushEndpointSchema,
    keys: z
      .object({
        p256dh: z
          .string()
          .min(16, "Invalid p256dh key")
          .max(MAX_PUSH_P256DH_LENGTH, "p256dh key is too long")
          .regex(BASE64URL_PATTERN, "Invalid p256dh key encoding"),
        auth: z
          .string()
          .min(8, "Invalid auth key")
          .max(MAX_PUSH_AUTH_LENGTH, "auth key is too long")
          .regex(BASE64URL_PATTERN, "Invalid auth key encoding"),
      })
      .strict(),
    userAgentLabel: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PUSH_USER_AGENT_LABEL_LENGTH)
      .optional(),
  })
  .strict();

export const updateNotificationSettingsSchema = z
  .object({
    notifyCheckIn: z.boolean().optional(),
    notifyCheckInTime: localTimeSchema.optional(),
    notifyBills: z.boolean().optional(),
    notifyBillsDaysBefore: z
      .number()
      .int()
      .min(MIN_BILLS_DAYS_BEFORE)
      .max(MAX_BILLS_DAYS_BEFORE)
      .optional(),
    notifyCardDue: z.boolean().optional(),
    notifyWeeklyRecap: z.boolean().optional(),
    notifyWeeklyRecapTime: localTimeSchema.optional(),
  })
  .strict();

/**
 * Checks whether a check-in date is valid for the user's current local date:
 * only today or yesterday is accepted.
 */
export function isValidCheckInDate(dateIso: string, todayIso: string): boolean {
  if (!isValidIsoDate(dateIso) || !isValidIsoDate(todayIso)) {
    return false;
  }
  return dateIso === todayIso || dateIso === addCalendarDays(todayIso, -1);
}

/**
 * Live-date guard immediately before claiming a daily check-in notification:
 * if the user's live local date has rolled over past the check-in's date,
 * the check-in must be skipped rather than sent after local midnight.
 */
export function shouldSkipCheckInForLiveDate(
  checkInDateIso: string,
  liveLocalDateIso: string,
): boolean {
  return checkInDateIso !== liveLocalDateIso;
}

/**
 * Validates and canonicalizes a post-sign-in return path.
 * Only `/check-in?date=YYYY-MM-DD` (with a real Gregorian calendar date and no
 * other query parameters or fragment) is accepted; everything else returns null.
 */
export function sanitizeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/check-in?") || trimmed.startsWith("//")) {
    return null;
  }
  if (trimmed.includes("#") || /[\s\u0000-\u001f\\]/.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://example.invalid");
  } catch {
    return null;
  }

  if (
    parsed.origin !== "https://example.invalid" ||
    parsed.pathname !== "/check-in" ||
    parsed.hash !== ""
  ) {
    return null;
  }

  const keys = Array.from(parsed.searchParams.keys());
  if (keys.length !== 1 || keys[0] !== "date") {
    return null;
  }

  const date = parsed.searchParams.get("date");
  if (!date || !isValidIsoDate(date)) {
    return null;
  }

  return `/check-in?date=${date}`;
}

/**
 * Resolves a notification URL against `origin` and keeps it only if the
 * resulting origin strictly equals `origin`; otherwise falls back to `"/"`.
 */
export function resolveSafeSameOriginUrl(
  rawUrl: unknown,
  origin: string,
): string {
  const baseOrigin = new URL(origin).origin;
  const fallback = new URL("/", baseOrigin).href;
  if (typeof rawUrl !== "string") {
    return fallback;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return fallback;
  }
  try {
    const resolved = new URL(trimmed, baseOrigin);
    if (resolved.origin !== baseOrigin) {
      return fallback;
    }
    return resolved.href;
  } catch {
    return fallback;
  }
}

/**
 * Whether Home should offer the one-tap "Nothing today" prompt in the evening.
 */
export function shouldShowEveningCheckInPrompt(params: {
  localMinutesOfDay: number;
  notifyCheckInTime: string;
  hasTransactionToday: boolean;
  hasCheckInToday: boolean;
}): boolean {
  if (params.hasTransactionToday || params.hasCheckInToday) {
    return false;
  }
  const configured =
    parseLocalTimeToMinutes(params.notifyCheckInTime) ??
    HOME_EVENING_PROMPT_MINUTES;
  const threshold = Math.min(HOME_EVENING_PROMPT_MINUTES, configured);
  return params.localMinutesOfDay >= threshold;
}

export interface SelectDueNotificationsInput {
  localDateTime: LocalDateTime;
  settings: NotificationSettings;
  upcomingItems: readonly UpcomingItem[];
  todayActivity: {
    hasTransaction: boolean;
    hasCheckIn: boolean;
  };
  hasActivityThisWeek: boolean;
}

/**
 * Pure domain selector for due push notifications at a given local date/time.
 *
 * - Never includes amounts, balances, or account numbers in returned params.
 * - Uses the same `UpcomingItem[]` list that Home's "Coming up" uses.
 * - Applies the 12-hour lateness rule (`isLate = minutesLate > 720`).
 * - Check-ins are only evaluated for `localDateTime.dateIso` (never sent after local midnight).
 */
export function selectDueNotifications(
  input: SelectDueNotificationsInput,
): DueNotification[] {
  const { localDateTime, settings, upcomingItems, todayActivity } = input;
  const results: DueNotification[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: DueNotification) => {
    const composite = `${item.kind}:${item.dedupeKey}`;
    if (seenKeys.has(composite)) return;
    seenKeys.add(composite);
    results.push(item);
  };

  const nowMs = localDateTime.instant.getTime();

  // 1. Daily check-in (today only; never after local midnight).
  if (
    settings.notifyCheckIn &&
    !todayActivity.hasTransaction &&
    !todayActivity.hasCheckIn
  ) {
    const targetMinutes =
      parseLocalTimeToMinutes(settings.notifyCheckInTime) ??
      parseLocalTimeToMinutes(DEFAULT_CHECK_IN_TIME)!;
    const scheduledMs = resolveLocalDateTimeToInstant(
      localDateTime.dateIso,
      targetMinutes,
      localDateTime.timeZone,
    ).getTime();
    if (nowMs >= scheduledMs) {
      const minutesLate = Math.floor((nowMs - scheduledMs) / 60_000);
      pushUnique({
        kind: "check_in",
        dedupeKey: localDateTime.dateIso,
        isLate: minutesLate > MAX_NOTIFICATION_LATENESS_MINUTES,
        minutesLate,
        params: {
          dateIso: localDateTime.dateIso,
        },
      });
    }
  }

  // 2. Date-based reminders (bills, subscriptions, expected income, card payments, certificates)
  // become due at 09:00 local time.
  const reminderScheduledMs = resolveLocalDateTimeToInstant(
    localDateTime.dateIso,
    REMINDER_DUE_MINUTES_OF_DAY,
    localDateTime.timeZone,
  ).getTime();
  if (nowMs >= reminderScheduledMs) {
    const reminderMinutesLate = Math.floor(
      (nowMs - reminderScheduledMs) / 60_000,
    );
    const reminderIsLate =
      reminderMinutesLate > MAX_NOTIFICATION_LATENESS_MINUTES;
    const daysBefore = Math.min(
      Math.max(settings.notifyBillsDaysBefore, MIN_BILLS_DAYS_BEFORE),
      MAX_BILLS_DAYS_BEFORE,
    );

    for (const item of upcomingItems) {
      const daysUntilDue = diffCalendarDays(localDateTime.dateIso, item.date);

      if (
        (item.kind === "bill" ||
          item.kind === "subscription" ||
          item.kind === "income") &&
        settings.notifyBills &&
        item.recurringItemId
      ) {
        if (daysBefore > 0 && daysUntilDue === daysBefore) {
          pushUnique({
            kind: item.kind,
            dedupeKey: `${item.recurringItemId}:${item.date}:advance`,
            isLate: reminderIsLate,
            minutesLate: reminderMinutesLate,
            params: {
              recurringItemId: item.recurringItemId,
              itemName: item.title,
              dueDate: item.date,
              daysUntilDue,
              stage: "advance",
            },
          });
        } else if (daysUntilDue === 0) {
          pushUnique({
            kind: item.kind,
            dedupeKey: `${item.recurringItemId}:${item.date}:due_day`,
            isLate: reminderIsLate,
            minutesLate: reminderMinutesLate,
            params: {
              recurringItemId: item.recurringItemId,
              itemName: item.title,
              dueDate: item.date,
              daysUntilDue: 0,
              stage: "due_day",
            },
          });
        }
      } else if (
        (item.kind === "credit_statement" || item.kind === "credit_purchase") &&
        settings.notifyCardDue &&
        item.accountId &&
        item.amountMinor !== null &&
        item.amountMinor > 0
      ) {
        if (daysBefore > 0 && daysUntilDue === daysBefore) {
          pushUnique({
            kind: "card_due",
            dedupeKey: `${item.accountId}:${item.date}:advance`,
            isLate: reminderIsLate,
            minutesLate: reminderMinutesLate,
            params: {
              accountId: item.accountId,
              accountName: item.title,
              dueDate: item.date,
              daysUntilDue,
              stage: "advance",
            },
          });
        } else if (daysUntilDue === 0) {
          pushUnique({
            kind: "card_due",
            dedupeKey: `${item.accountId}:${item.date}:due_day`,
            isLate: reminderIsLate,
            minutesLate: reminderMinutesLate,
            params: {
              accountId: item.accountId,
              accountName: item.title,
              dueDate: item.date,
              daysUntilDue: 0,
              stage: "due_day",
            },
          });
        }
      } else if (
        item.kind === "certificate_expiry" &&
        settings.notifyCardDue &&
        item.accountId
      ) {
        for (const certStage of CERTIFICATE_REMINDER_STAGES) {
          if (daysUntilDue === certStage.daysBefore) {
            pushUnique({
              kind: "certificate_expiry",
              dedupeKey: `${item.accountId}:${item.date}:${certStage.stage}`,
              isLate: reminderIsLate,
              minutesLate: reminderMinutesLate,
              params: {
                accountId: item.accountId,
                accountName: item.title,
                endDate: item.date,
                daysUntilDue: certStage.daysBefore,
                stage: certStage.stage,
              },
            });
          }
        }
      }
    }
  }

  // 3. Weekly recap: Friday at chosen time (and Saturday for lateness window check),
  // only if there was any activity that week.
  if (
    settings.notifyWeeklyRecap &&
    input.hasActivityThisWeek &&
    (localDateTime.isoWeekday === 5 || localDateTime.isoWeekday === 6)
  ) {
    const recapTargetMinutes =
      parseLocalTimeToMinutes(settings.notifyWeeklyRecapTime) ??
      parseLocalTimeToMinutes(DEFAULT_WEEKLY_RECAP_TIME)!;
    const fridayIso =
      localDateTime.isoWeekday === 5
        ? localDateTime.dateIso
        : addCalendarDays(localDateTime.dateIso, -1);
    const recapScheduledMs = resolveLocalDateTimeToInstant(
      fridayIso,
      recapTargetMinutes,
      localDateTime.timeZone,
    ).getTime();

    if (nowMs >= recapScheduledMs) {
      const minutesLate = Math.floor((nowMs - recapScheduledMs) / 60_000);
      pushUnique({
        kind: "weekly_recap",
        dedupeKey: localDateTime.weekKey,
        isLate: minutesLate > MAX_NOTIFICATION_LATENESS_MINUTES,
        minutesLate,
        params: {
          weekKey: localDateTime.weekKey,
        },
      });
    }
  }

  return results;
}
