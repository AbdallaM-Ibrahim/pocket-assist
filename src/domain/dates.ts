import { z } from "zod";

export const DEFAULT_TIMEZONE = "Africa/Cairo";
export const MIN_BOUNDED_YEAR = 2000;
export const MAX_BOUNDED_YEAR = 2100;

let supportedTimeZonesCache: ReadonlySet<string> | null = null;

function getSupportedTimeZones(): ReadonlySet<string> {
  if (!supportedTimeZonesCache) {
    supportedTimeZonesCache = new Set(Intl.supportedValuesOf("timeZone"));
  }
  return supportedTimeZonesCache;
}

/**
 * Resolves an IANA timezone name accepted by the runtime's Intl API to its
 * canonical IANA name, or returns null if invalid or a raw UTC offset (e.g. "+02:00").
 */
export function canonicalizeTimeZone(tz: string): string | null {
  const trimmed = tz.trim();
  if (trimmed.length === 0 || trimmed.length > 100 || trimmed.includes("\0")) {
    return null;
  }
  // Reject raw UTC offsets such as "+02:00", "-0500", "GMT+2", "UTC+02:00".
  if (/^[+-]/.test(trimmed) || /^(?:GMT|UTC)[+-]/i.test(trimmed)) {
    return null;
  }
  try {
    const resolved = new Intl.DateTimeFormat("en-US", {
      timeZone: trimmed,
    }).resolvedOptions().timeZone;
    if (!resolved) {
      return null;
    }
    if (resolved === "UTC" || getSupportedTimeZones().has(resolved)) {
      return resolved;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a string is a valid IANA time zone supported by the runtime's Intl API.
 */
export function isValidTimeZone(tz: string): boolean {
  return canonicalizeTimeZone(tz) !== null;
}

export const timeZoneSchema = z
  .string()
  .trim()
  .transform((val, ctx) => {
    const canonical = canonicalizeTimeZone(val);
    if (!canonical) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid IANA timezone",
      });
      return z.NEVER;
    }
    return canonical;
  });

/**
 * Returns the number of calendar days in the given 1-based month (1..12).
 */
export function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function formatYmd(
  year: number,
  month1Based: number,
  day: number,
): string {
  const y = String(year).padStart(4, "0");
  const m = String(month1Based).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Validates that a string is a real Gregorian calendar date in YYYY-MM-DD format.
 * Rejects impossible dates such as 2026-02-30 or 2025-02-29.
 */
export function isValidIsoDate(value: string): boolean {
  if (value.length !== 10 || value[4] !== "-" || value[7] !== "-") {
    return false;
  }
  for (let i = 0; i < 10; i++) {
    if (i === 4 || i === 7) continue;
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) {
      return false;
    }
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  return day <= daysInMonth(year, month);
}

export const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, "Invalid calendar date (expected YYYY-MM-DD)");

/**
 * Validates that a string is a real Gregorian calendar date within 2000-2100.
 */
export function isBoundedIsoDate(value: string): boolean {
  if (!isValidIsoDate(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  return year >= MIN_BOUNDED_YEAR && year <= MAX_BOUNDED_YEAR;
}

export const boundedIsoDateSchema = z
  .string()
  .refine(
    isBoundedIsoDate,
    `Date must be a valid calendar date between ${MIN_BOUNDED_YEAR} and ${MAX_BOUNDED_YEAR}`,
  );

/**
 * Adds `days` calendar days to a valid YYYY-MM-DD date string.
 */
export function addCalendarDays(isoDate: string, days: number): string {
  if (!isValidIsoDate(isoDate)) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return formatYmd(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
  );
}

/**
 * Returns the signed number of calendar days from `fromIsoDate` to `toIsoDate`
 * (`to - from`).
 */
export function diffCalendarDays(
  fromIsoDate: string,
  toIsoDate: string,
): number {
  if (!isValidIsoDate(fromIsoDate) || !isValidIsoDate(toIsoDate)) {
    throw new RangeError("Invalid ISO date");
  }
  const fromMs = Date.UTC(
    Number(fromIsoDate.slice(0, 4)),
    Number(fromIsoDate.slice(5, 7)) - 1,
    Number(fromIsoDate.slice(8, 10)),
  );
  const toMs = Date.UTC(
    Number(toIsoDate.slice(0, 4)),
    Number(toIsoDate.slice(5, 7)) - 1,
    Number(toIsoDate.slice(8, 10)),
  );
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Computes the number of whole calendar months elapsed from `fromIsoDate` to
 * `toIsoDate`, clamped at 0 when `toIsoDate < fromIsoDate`.
 */
export function wholeMonthsBetween(
  fromIsoDate: string,
  toIsoDate: string,
): number {
  if (!isValidIsoDate(fromIsoDate) || !isValidIsoDate(toIsoDate)) {
    throw new RangeError("Invalid ISO date");
  }
  if (toIsoDate <= fromIsoDate) {
    return 0;
  }
  const fromY = Number(fromIsoDate.slice(0, 4));
  const fromM = Number(fromIsoDate.slice(5, 7));
  const fromD = Number(fromIsoDate.slice(8, 10));

  const toY = Number(toIsoDate.slice(0, 4));
  const toM = Number(toIsoDate.slice(5, 7));
  const toD = Number(toIsoDate.slice(8, 10));

  let months = (toY - fromY) * 12 + (toM - fromM);
  const clampedAnchorInToMonth = Math.min(fromD, daysInMonth(toY, toM));
  if (toD < clampedAnchorInToMonth) {
    months -= 1;
  }
  return Math.max(0, months);
}

/**
 * Formats an instant into a local YYYY-MM-DD calendar date in the given IANA timezone.
 */
export function toLocalIsoDateInTimeZone(
  instant: Date,
  timeZone?: string | null,
): string {
  const tz =
    timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);

  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * Returns today's YYYY-MM-DD local calendar date in the user's IANA timezone
 * (defaults to Africa/Cairo).
 */
export function getTodayInTimeZone(
  timeZone?: string | null,
  now: Date = new Date(),
): string {
  return toLocalIsoDateInTimeZone(now, timeZone);
}

export interface LocalDateTime {
  dateIso: string;
  hour: number;
  minute: number;
  minutesOfDay: number;
  /** 1 = Monday .. 7 = Sunday */
  isoWeekday: number;
  weekKey: string;
  /** Original UTC instant this local date/time was computed from. */
  instant: Date;
  /** Effective canonical IANA timezone used. */
  timeZone: string;
}

function getTimeZoneOffsetMs(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instantMs));

  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  if (hour === 24) hour = 0;
  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtcMs - instantMs;
}

/**
 * Resolves a local wall-clock calendar date and minutes-since-midnight in an
 * IANA timezone to a real UTC instant using compatible DST disambiguation:
 * - For ambiguous (fall-back) times, returns the earlier occurrence.
 * - For non-existent (spring-forward gap) times, shifts forward by the DST jump.
 */
export function resolveLocalDateTimeToInstant(
  dateIso: string,
  minutesOfDay: number,
  timeZone?: string | null,
): Date {
  if (!isValidIsoDate(dateIso)) {
    throw new RangeError(`Invalid ISO date: ${dateIso}`);
  }
  const tz =
    (timeZone ? canonicalizeTimeZone(timeZone) : null) ?? DEFAULT_TIMEZONE;
  const year = Number(dateIso.slice(0, 4));
  const month = Number(dateIso.slice(5, 7));
  const day = Number(dateIso.slice(8, 10));
  const clampedMinutes = Math.max(0, Math.min(1439, Math.floor(minutesOfDay)));
  const hour = Math.floor(clampedMinutes / 60);
  const minute = clampedMinutes % 60;

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  const offset1 = getTimeZoneOffsetMs(targetWallMs, tz);
  const candidate1 = targetWallMs - offset1;
  const offset2 = getTimeZoneOffsetMs(candidate1, tz);
  const candidate2 = targetWallMs - offset2;

  const matchesWall = (ms: number) =>
    ms + getTimeZoneOffsetMs(ms, tz) === targetWallMs;

  if (matchesWall(candidate2)) {
    const oneHourEarlier = candidate2 - 3_600_000;
    if (matchesWall(oneHourEarlier)) {
      return new Date(oneHourEarlier);
    }
    return new Date(candidate2);
  }

  if (matchesWall(candidate1)) {
    return new Date(candidate1);
  }

  const preGapOffset = getTimeZoneOffsetMs(candidate2 - 3_600_000, tz);
  return new Date(targetWallMs - preGapOffset);
}

/**
 * Resolves an instant into the local calendar date, 24-hour clock time (00:00..23:59),
 * ISO weekday, and ISO week key in the given IANA timezone.
 */
export function getLocalDateTimeInTimeZone(
  instant: Date,
  timeZone?: string | null,
): LocalDateTime {
  const tz =
    (timeZone ? canonicalizeTimeZone(timeZone) : null) ?? DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);

  let year = "";
  let month = "";
  let day = "";
  let hourStr = "0";
  let minuteStr = "0";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hourStr = part.value;
    else if (part.type === "minute") minuteStr = part.value;
  }

  const dateIso = `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  // Guard against any runtime returning "24" for midnight despite hourCycle: "h23".
  const rawHour = Number(hourStr);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(minuteStr);
  const bounds = getIsoWeekBounds(dateIso);

  return {
    dateIso,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    isoWeekday: bounds.isoWeekday,
    weekKey: bounds.weekKey,
    instant,
    timeZone: tz,
  };
}

/**
 * Validates a 24-hour local time string in HH:MM format (00:00..23:59).
 */
export function isValidLocalTime(value: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);
}

/**
 * Parses a valid HH:MM string into minutes since midnight (0..1439), or null if invalid.
 */
export function parseLocalTimeToMinutes(value: string): number | null {
  if (!isValidLocalTime(value)) {
    return null;
  }
  const hour = Number(value.slice(0, 2));
  const minute = Number(value.slice(3, 5));
  return hour * 60 + minute;
}

export const localTimeSchema = z
  .string()
  .refine(isValidLocalTime, "Invalid local time (expected HH:MM)");

export interface IsoWeekBounds {
  weekKey: string;
  isoYear: number;
  isoWeek: number;
  /** 1 = Monday .. 7 = Sunday */
  isoWeekday: number;
  mondayIso: string;
  sundayIso: string;
}

/**
 * Computes ISO 8601 week bounds and key (`YYYY-Www`) for a valid YYYY-MM-DD date.
 */
export function getIsoWeekBounds(isoDate: string): IsoWeekBounds {
  if (!isValidIsoDate(isoDate)) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));

  const d = new Date(Date.UTC(year, month - 1, day));
  const jsDay = d.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const isoWeekday = jsDay === 0 ? 7 : jsDay;

  const mondayIso = addCalendarDays(isoDate, -(isoWeekday - 1));
  const sundayIso = addCalendarDays(mondayIso, 6);

  // ISO week year is the year of the Thursday of this week.
  const thursdayIso = addCalendarDays(mondayIso, 3);
  const isoYear = Number(thursdayIso.slice(0, 4));

  // Week 1 is the week containing January 4th of `isoYear`.
  const jan4 = `${String(isoYear).padStart(4, "0")}-01-04`;
  const jan4Date = new Date(Date.UTC(isoYear, 0, 4));
  const jan4JsDay = jan4Date.getUTCDay();
  const jan4IsoWeekday = jan4JsDay === 0 ? 7 : jan4JsDay;
  const week1Monday = addCalendarDays(jan4, -(jan4IsoWeekday - 1));

  const daysSinceWeek1Monday = diffCalendarDays(week1Monday, mondayIso);
  const isoWeek = Math.floor(daysSinceWeek1Monday / 7) + 1;
  const weekKey = `${String(isoYear).padStart(4, "0")}-W${String(isoWeek).padStart(2, "0")}`;

  return {
    weekKey,
    isoYear,
    isoWeek,
    isoWeekday,
    mondayIso,
    sundayIso,
  };
}

export function getIsoWeekKey(isoDate: string): string {
  return getIsoWeekBounds(isoDate).weekKey;
}

export function isValidIsoWeekKey(value: string): boolean {
  const match = /^(\d{4})-W(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const isoYear = Number(match[1]);
  const isoWeek = Number(match[2]);
  if (isoYear < 1900 || isoYear > 9999 || isoWeek < 1 || isoWeek > 53) {
    return false;
  }
  // December 28 is always in the final ISO week of its ISO year (52 or 53).
  const lastWeekOfYear = getIsoWeekBounds(
    `${String(isoYear).padStart(4, "0")}-12-28`,
  ).isoWeek;
  return isoWeek <= lastWeekOfYear;
}

export function isCurrentOrPreviousIsoWeek(
  weekKey: string,
  todayIso: string,
): boolean {
  if (!isValidIsoWeekKey(weekKey) || !isValidIsoDate(todayIso)) {
    return false;
  }
  const currentWeekKey = getIsoWeekBounds(todayIso).weekKey;
  const previousWeekKey = getIsoWeekBounds(addCalendarDays(todayIso, -7)).weekKey;
  return weekKey === currentWeekKey || weekKey === previousWeekKey;
}

/**
 * Returns chronological month-end dates for up to `maxMonths` months ending at
 * `todayIso` (the final point is `todayIso` itself for the current month).
 * If `earliestDate` is provided, stops once the month containing `earliestDate`
 * is reached (always returning at least 1 point: `todayIso`).
 */
export function getMonthEndPoints(
  todayIso: string,
  maxMonths: number = 12,
  earliestDate?: string | null,
): string[] {
  if (!isValidIsoDate(todayIso)) {
    throw new RangeError(`Invalid ISO date: ${todayIso}`);
  }
  const limit = Math.max(1, Math.min(24, maxMonths));
  const pointsDesc: string[] = [todayIso];

  let year = Number(todayIso.slice(0, 4));
  let month = Number(todayIso.slice(5, 7));

  const earliestYm =
    earliestDate && isValidIsoDate(earliestDate)
      ? earliestDate.slice(0, 7)
      : null;

  for (let i = 1; i < limit; i++) {
    const currentYm = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
    if (earliestYm && currentYm <= earliestYm) {
      break;
    }
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
    const lastDay = daysInMonth(year, month);
    pointsDesc.push(formatYmd(year, month, lastDay));
  }

  return pointsDesc.reverse();
}
