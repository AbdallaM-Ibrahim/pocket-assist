import { describe, expect, it } from "vitest";
import { getLocalDateTimeInTimeZone } from "./dates";
import { computeStreak } from "./insights";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  isAllowedPushEndpoint,
  isValidCheckInDate,
  selectDueNotifications,
  shouldShowEveningCheckInPrompt,
  type NotificationSettings,
} from "./notifications";
import { buildUpcomingItems, type UpcomingItem } from "./recurring";

function makeUpcoming(overrides: Partial<UpcomingItem> = {}): UpcomingItem {
  return {
    id: "recurring:item-1:2026-05-15",
    kind: "bill",
    title: "Internet",
    date: "2026-05-15",
    amountMinor: 50_000,
    currency: "EGP",
    homeAmountMinor: 50_000,
    overdue: false,
    recurringItemId: "item-1",
    accountId: null,
    defaultAccountId: null,
    categoryId: null,
    isVariable: false,
    ...overrides,
  };
}

describe("isAllowedPushEndpoint", () => {
  it("accepts the four known push services over https", () => {
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc123"),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint(
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB",
      ),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint("https://web.push.apple.com/QBS1234567890"),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint(
        "https://wns2-bl2p.notify.windows.com/w/?token=abc",
      ),
    ).toBe(true);
  });

  it("rejects http, IP literals, localhost, look-alike hosts, credentials, and ports", () => {
    // http
    expect(
      isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc123"),
    ).toBe(false);
    // IP literals
    expect(isAllowedPushEndpoint("https://127.0.0.1/push/1")).toBe(false);
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(isAllowedPushEndpoint("https://[::1]/push/1")).toBe(false);
    // localhost
    expect(isAllowedPushEndpoint("https://localhost/push/1")).toBe(false);
    // look-alike hosts
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com.evil.test/fcm/send/1"),
    ).toBe(false);
    expect(
      isAllowedPushEndpoint("https://sub.fcm.googleapis.com/fcm/send/1"),
    ).toBe(false);
    expect(
      isAllowedPushEndpoint("https://evilpush.services.mozilla.com/wpush/v2/1"),
    ).toBe(false);
    expect(isAllowedPushEndpoint("https://push.apple.com/token")).toBe(false);
    expect(isAllowedPushEndpoint("https://notify.windows.com/w/1")).toBe(false);
    // credentials in URL
    expect(
      isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/fcm/send/1"),
    ).toBe(false);
    expect(
      isAllowedPushEndpoint("https://user@web.push.apple.com/token"),
    ).toBe(false);
    // non-default port
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com:8443/fcm/send/1"),
    ).toBe(false);
    // empty path or over-length
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/")).toBe(false);
    expect(
      isAllowedPushEndpoint(`https://fcm.googleapis.com/${"a".repeat(2100)}`),
    ).toBe(false);
  });
});

describe("selectDueNotifications", () => {
  const baseSettings: NotificationSettings = {
    ...DEFAULT_NOTIFICATION_SETTINGS,
  };

  it("selects check-in at or after chosen time when no transaction or check-in today", () => {
    // 2026-05-12 is Tuesday. Africa/Cairo is UTC+3 in May (DST).
    // 17:59 UTC = 20:59 Cairo (before 21:00)
    const before = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T17:59:00Z"),
      "Africa/Cairo",
    );
    expect(before.dateIso).toBe("2026-05-12");
    expect(before.hour).toBe(20);
    expect(before.minute).toBe(59);

    expect(
      selectDueNotifications({
        localDateTime: before,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: false, hasCheckIn: false },
        hasActivityThisWeek: false,
      }),
    ).toEqual([]);

    // 18:00 UTC = 21:00 Cairo (at 21:00)
    const atTime = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T18:00:00Z"),
      "Africa/Cairo",
    );
    const due = selectDueNotifications({
      localDateTime: atTime,
      settings: baseSettings,
      upcomingItems: [],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      kind: "check_in",
      dedupeKey: "2026-05-12",
      isLate: false,
      params: { dateIso: "2026-05-12" },
    });
  });

  it("suppresses check-in when user recorded a transaction or check-in, and never sends after local midnight", () => {
    const eveningCairo = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T18:30:00Z"),
      "Africa/Cairo",
    );

    expect(
      selectDueNotifications({
        localDateTime: eveningCairo,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: true, hasCheckIn: false },
        hasActivityThisWeek: true,
      }),
    ).toEqual([]);

    expect(
      selectDueNotifications({
        localDateTime: eveningCairo,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: false, hasCheckIn: true },
        hasActivityThisWeek: true,
      }),
    ).toEqual([]);

    // 21:05 UTC = 00:05 next day (2026-05-13) in Africa/Cairo: yesterday's check-in is not emitted
    const afterMidnightCairo = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T21:05:00Z"),
      "Africa/Cairo",
    );
    expect(afterMidnightCairo.dateIso).toBe("2026-05-13");
    expect(afterMidnightCairo.hour).toBe(0);
    expect(
      selectDueNotifications({
        localDateTime: afterMidnightCairo,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: false, hasCheckIn: false },
        hasActivityThisWeek: false,
      }),
    ).toEqual([]);
  });

  it("handles day boundaries accurately in America/New_York vs Africa/Cairo", () => {
    // 2026-05-13T01:30:00Z is:
    // - 2026-05-12 21:30 in America/New_York (EDT, UTC-4) -> check-in due for 2026-05-12!
    // - 2026-05-13 04:30 in Africa/Cairo (EEST, UTC+3) -> nothing due yet.
    const instant = new Date("2026-05-13T01:30:00Z");

    const nyLocal = getLocalDateTimeInTimeZone(instant, "America/New_York");
    expect(nyLocal.dateIso).toBe("2026-05-12");
    expect(nyLocal.hour).toBe(21);

    const nyDue = selectDueNotifications({
      localDateTime: nyLocal,
      settings: baseSettings,
      upcomingItems: [],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });
    expect(nyDue).toHaveLength(1);
    expect(nyDue[0]?.dedupeKey).toBe("2026-05-12");

    const cairoLocal = getLocalDateTimeInTimeZone(instant, "Africa/Cairo");
    expect(cairoLocal.dateIso).toBe("2026-05-13");
    expect(cairoLocal.hour).toBe(4);
    expect(
      selectDueNotifications({
        localDateTime: cairoLocal,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: false, hasCheckIn: false },
        hasActivityThisWeek: false,
      }),
    ).toEqual([]);
  });

  it("selects bill, subscription, and expected income N days before and on due date, with stable dedupe keys", () => {
    const upcoming: UpcomingItem[] = [
      makeUpcoming({
        id: "recurring:bill-1:2026-05-15",
        kind: "bill",
        title: "Internet",
        date: "2026-05-15",
        recurringItemId: "bill-1",
      }),
      makeUpcoming({
        id: "recurring:sub-1:2026-05-12",
        kind: "subscription",
        title: "Cloud Storage",
        date: "2026-05-12",
        recurringItemId: "sub-1",
      }),
      makeUpcoming({
        id: "recurring:inc-1:2026-05-15",
        kind: "income",
        title: "Salary",
        date: "2026-05-15",
        recurringItemId: "inc-1",
      }),
    ];

    // 2026-05-12 09:00 Cairo (06:00 UTC)
    const morning = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T06:00:00Z"),
      "Africa/Cairo",
    );

    const due = selectDueNotifications({
      localDateTime: morning,
      settings: { ...baseSettings, notifyBillsDaysBefore: 3 },
      upcomingItems: upcoming,
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });

    expect(due).toHaveLength(3);
    expect(due).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "bill",
          dedupeKey: "bill-1:2026-05-15:advance",
          isLate: false,
          params: {
            itemName: "Internet",
            dueDate: "2026-05-15",
            daysUntilDue: 3,
            stage: "advance",
          },
        }),
        expect.objectContaining({
          kind: "subscription",
          dedupeKey: "sub-1:2026-05-12:due_day",
          isLate: false,
          params: {
            itemName: "Cloud Storage",
            dueDate: "2026-05-12",
            daysUntilDue: 0,
            stage: "due_day",
          },
        }),
        expect.objectContaining({
          kind: "income",
          dedupeKey: "inc-1:2026-05-15:advance",
          isLate: false,
          params: {
            itemName: "Salary",
            dueDate: "2026-05-15",
            daysUntilDue: 3,
            stage: "advance",
          },
        }),
      ]),
    );

    // Privacy check: serialized params contain no amount/balance numbers
    expect(JSON.stringify(due)).not.toContain("50000");
  });

  it("emits nothing for confirmed or skipped occurrences (advanced nextDueDate)", () => {
    // Once 2026-05-12 occurrence is confirmed/skipped, nextDueDate moves to 2026-06-12.
    const upcoming = buildUpcomingItems({
      todayIso: "2026-05-12",
      windowDays: 30,
      recurring: [
        {
          id: "bill-1",
          kind: "bill",
          name: "Internet",
          nextDueDate: "2026-06-12",
          expectedAmountMinor: 50_000,
          currency: "EGP",
          homeAmountMinor: 50_000,
          defaultAccountId: null,
          categoryId: null,
          isVariable: false,
          active: true,
        },
      ],
      creditStatements: [],
      creditPurchases: [],
      certificates: [],
    });

    const morning = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T06:00:00Z"),
      "Africa/Cairo",
    );

    const due = selectDueNotifications({
      localDateTime: morning,
      settings: baseSettings,
      upcomingItems: upcoming,
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });
    expect(due).toEqual([]);
  });

  it("selects card payment due (statement & per-purchase) and certificate expiry (14d and 1d)", () => {
    const upcoming = buildUpcomingItems({
      todayIso: "2026-05-12",
      windowDays: 30,
      recurring: [],
      creditStatements: [
        {
          accountId: "card-1",
          accountName: "Bank Visa",
          currency: "EGP",
          statementDueDate: "2026-05-15",
          statementDueMinor: 120_000,
          homeAmountMinor: 120_000,
        },
      ],
      creditPurchases: [
        // Two purchases on same pay-later account due today -> should collapse to 1 notification
        {
          accountId: "paylater-1",
          accountName: "Food Credit",
          currency: "EGP",
          transactionId: "tx-1",
          dueDate: "2026-05-12",
          remainingAmountMinor: 10_000,
          homeAmountMinor: 10_000,
        },
        {
          accountId: "paylater-1",
          accountName: "Food Credit",
          currency: "EGP",
          transactionId: "tx-2",
          dueDate: "2026-05-12",
          remainingAmountMinor: 20_000,
          homeAmountMinor: 20_000,
        },
      ],
      certificates: [
        {
          accountId: "card-1",
          accountName: "Bank Visa",
          certificateEndDate: "2026-05-26", // 14 days from 2026-05-12
        },
        {
          accountId: "card-2",
          accountName: "Gold Card",
          certificateEndDate: "2026-05-13", // 1 day from 2026-05-12
        },
      ],
    });

    const morning = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T06:00:00Z"),
      "Africa/Cairo",
    );

    const due = selectDueNotifications({
      localDateTime: morning,
      settings: baseSettings,
      upcomingItems: upcoming,
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });

    expect(due).toHaveLength(4);
    expect(due.map((d) => `${d.kind}:${d.dedupeKey}`)).toEqual([
      "card_due:paylater-1:2026-05-12:due_day",
      "certificate_expiry:card-2:2026-05-13:1d",
      "card_due:card-1:2026-05-15:advance",
      "certificate_expiry:card-1:2026-05-26:14d",
    ]);
  });

  it("selects weekly recap on Friday at chosen time only when there was activity that week", () => {
    // 2026-05-15 is Friday. 15:00 UTC = 18:00 Cairo
    const fridayEvening = getLocalDateTimeInTimeZone(
      new Date("2026-05-15T15:00:00Z"),
      "Africa/Cairo",
    );
    expect(fridayEvening.isoWeekday).toBe(5);

    expect(
      selectDueNotifications({
        localDateTime: fridayEvening,
        settings: baseSettings,
        upcomingItems: [],
        todayActivity: { hasTransaction: false, hasCheckIn: false },
        hasActivityThisWeek: false,
      }),
    ).toEqual([]);

    const due = selectDueNotifications({
      localDateTime: fridayEvening,
      settings: baseSettings,
      upcomingItems: [],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: true,
    });
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      kind: "weekly_recap",
      dedupeKey: "2026-W20",
      isLate: false,
    });
  });

  it("marks notifications missed by more than 12 hours as isLate=true", () => {
    // Morning reminder due at 09:00.
    // 21:00 Cairo = 12h00m late -> NOT late (<= 720 min)
    const at12h = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T18:00:00Z"),
      "Africa/Cairo",
    );
    const dueAt12h = selectDueNotifications({
      localDateTime: at12h,
      settings: { ...baseSettings, notifyCheckIn: false },
      upcomingItems: [makeUpcoming({ date: "2026-05-12" })],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });
    expect(dueAt12h[0]?.isLate).toBe(false);

    // 21:05 Cairo = 12h05m late -> IS late (> 720 min)
    const past12h = getLocalDateTimeInTimeZone(
      new Date("2026-05-12T18:05:00Z"),
      "Africa/Cairo",
    );
    const duePast12h = selectDueNotifications({
      localDateTime: past12h,
      settings: { ...baseSettings, notifyCheckIn: false },
      upcomingItems: [makeUpcoming({ date: "2026-05-12" })],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: false,
    });
    expect(duePast12h[0]?.isLate).toBe(true);

    // Weekly recap Friday 18:00 -> Saturday 07:00 is 13h late -> isLate=true
    const satMorning = getLocalDateTimeInTimeZone(
      new Date("2026-05-16T04:00:00Z"),
      "Africa/Cairo",
    );
    const recapLate = selectDueNotifications({
      localDateTime: satMorning,
      settings: baseSettings,
      upcomingItems: [],
      todayActivity: { hasTransaction: false, hasCheckIn: false },
      hasActivityThisWeek: true,
    });
    expect(recapLate).toHaveLength(1);
    expect(recapLate[0]?.kind).toBe("weekly_recap");
    expect(recapLate[0]?.isLate).toBe(true);
  });
});

describe("check-ins and streak", () => {
  it("accepts only today or yesterday for check-in dates", () => {
    expect(isValidCheckInDate("2026-05-12", "2026-05-12")).toBe(true);
    expect(isValidCheckInDate("2026-05-11", "2026-05-12")).toBe(true);
    expect(isValidCheckInDate("2026-05-10", "2026-05-12")).toBe(false);
    expect(isValidCheckInDate("2026-05-13", "2026-05-12")).toBe(false);
    expect(isValidCheckInDate("not-a-date", "2026-05-12")).toBe(false);
  });

  it("shows evening Home check-in prompt only in the evening when nothing was logged", () => {
    expect(
      shouldShowEveningCheckInPrompt({
        localMinutesOfDay: 17 * 60 + 59,
        notifyCheckInTime: "21:00",
        hasTransactionToday: false,
        hasCheckInToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowEveningCheckInPrompt({
        localMinutesOfDay: 18 * 60,
        notifyCheckInTime: "21:00",
        hasTransactionToday: false,
        hasCheckInToday: false,
      }),
    ).toBe(true);
    expect(
      shouldShowEveningCheckInPrompt({
        localMinutesOfDay: 20 * 60,
        notifyCheckInTime: "21:00",
        hasTransactionToday: true,
        hasCheckInToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowEveningCheckInPrompt({
        localMinutesOfDay: 20 * 60,
        notifyCheckInTime: "21:00",
        hasTransactionToday: false,
        hasCheckInToday: true,
      }),
    ).toBe(false);
  });

  it("counts a week with only a no-spend check-in toward the weekly streak", () => {
    // 2026-05-12 is in W20, 2026-05-06 is in W19 (check-in only), 2026-04-29 is in W18
    const streak = computeStreak({
      activityDates: ["2026-04-29", "2026-05-06", "2026-05-12"],
      todayIso: "2026-05-12",
    });
    expect(streak.currentWeeks).toBe(3);
    expect(streak.hasActivityThisWeek).toBe(true);
  });
});
