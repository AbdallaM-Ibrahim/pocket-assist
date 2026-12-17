import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  canonicalizeTimeZone,
  diffCalendarDays,
  getTodayInTimeZone,
  isBoundedIsoDate,
  isCurrentOrPreviousIsoWeek,
  isValidIsoDate,
  isValidIsoWeekKey,
  isValidTimeZone,
  timeZoneSchema,
  toLocalIsoDateInTimeZone,
  wholeMonthsBetween,
} from "./dates";

describe("dates domain utilities", () => {
  it("validates real Gregorian calendar dates and rejects invalid ones", () => {
    expect(isValidIsoDate("2026-02-28")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2025-02-29")).toBe(false);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-04-31")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2026-00-10")).toBe(false);
    expect(isValidIsoDate("2026-2-05")).toBe(false);
    expect(isValidIsoDate("not-a-date")).toBe(false);
  });

  it("validates and canonicalizes IANA timezones accepted by Intl and rejects raw offsets", () => {
    expect(isValidTimeZone("Africa/Cairo")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(canonicalizeTimeZone("Etc/UTC")).toBe("UTC");
    expect(canonicalizeTimeZone("UTC")).toBe("UTC");
    expect(timeZoneSchema.parse("Egypt")).toBe("Africa/Cairo");
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    // Reject raw UTC offsets
    expect(isValidTimeZone("+02:00")).toBe(false);
    expect(isValidTimeZone("-05:00")).toBe(false);
    expect(isValidTimeZone("+0200")).toBe(false);
    expect(isValidTimeZone("GMT+2")).toBe(false);
    expect(isValidTimeZone("UTC+02:00")).toBe(false);
    expect(timeZoneSchema.safeParse("+02:00").success).toBe(false);
  });

  it("bounds schedule and transaction dates to 2000-2100", () => {
    expect(isBoundedIsoDate("2000-01-01")).toBe(true);
    expect(isBoundedIsoDate("2100-12-31")).toBe(true);
    expect(isBoundedIsoDate("1999-12-31")).toBe(false);
    expect(isBoundedIsoDate("2101-01-01")).toBe(false);
  });

  it("computes local date in timezone accurately across midnight boundaries", () => {
    // 2026-03-10 22:30 UTC is 2026-03-11 00:30 in Africa/Cairo (UTC+2)
    const instant = new Date("2026-03-10T22:30:00Z");
    expect(toLocalIsoDateInTimeZone(instant, "Africa/Cairo")).toBe("2026-03-11");
    expect(toLocalIsoDateInTimeZone(instant, "UTC")).toBe("2026-03-10");
    expect(getTodayInTimeZone(null, instant)).toBe("2026-03-11");
  });

  it("adds and diffs calendar days", () => {
    expect(addCalendarDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addCalendarDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(diffCalendarDays("2026-03-01", "2026-03-15")).toBe(14);
    expect(diffCalendarDays("2026-03-15", "2026-03-10")).toBe(-5);
  });

  it("computes whole months between dates with end-of-month clamping", () => {
    expect(wholeMonthsBetween("2026-01-15", "2026-01-15")).toBe(0);
    expect(wholeMonthsBetween("2026-01-15", "2026-02-14")).toBe(0);
    expect(wholeMonthsBetween("2026-01-15", "2026-02-15")).toBe(1);
    expect(wholeMonthsBetween("2026-01-31", "2026-02-28")).toBe(1);
    expect(wholeMonthsBetween("2026-01-31", "2026-03-30")).toBe(1);
    expect(wholeMonthsBetween("2026-01-31", "2026-03-31")).toBe(2);
    expect(wholeMonthsBetween("2026-05-01", "2026-03-01")).toBe(0);
  });

  it("validates real ISO weeks and checks current/previous ISO week (O9)", () => {
    // 2026 has 53 ISO weeks (2026-01-01 is Thu); 2025 has 52 ISO weeks.
    expect(isValidIsoWeekKey("2026-W53")).toBe(true);
    expect(isValidIsoWeekKey("2025-W53")).toBe(false);
    expect(isValidIsoWeekKey("2025-W52")).toBe(true);
    expect(isValidIsoWeekKey("2026-W00")).toBe(false);
    expect(isValidIsoWeekKey("2026-W54")).toBe(false);

    // 2026-03-20 is in 2026-W12; previous week is 2026-W11.
    expect(isCurrentOrPreviousIsoWeek("2026-W12", "2026-03-20")).toBe(true);
    expect(isCurrentOrPreviousIsoWeek("2026-W11", "2026-03-20")).toBe(true);
    expect(isCurrentOrPreviousIsoWeek("2026-W10", "2026-03-20")).toBe(false);
    expect(isCurrentOrPreviousIsoWeek("2026-W13", "2026-03-20")).toBe(false);
  });
});
