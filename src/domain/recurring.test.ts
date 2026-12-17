import { describe, expect, it } from "vitest";
import {
  advanceDueDate,
  allocateWalletBalanceAcrossBills,
  buildUpcomingItems,
  canSkipRecurringItem,
  computeBillReserveNetOfWallet,
  computeFirstDueDateForDay,
  computeSubscriptionBurnTotals,
  computeSubscriptionMetrics,
  computeSubscriptionMonthlyEquivalentMinor,
  estimateVariableBillMinor,
} from "./recurring";

describe("recurring domain utilities", () => {
  it("advances monthly due dates with clamping and recovers anchorDay without drifting", () => {
    const schedule = {
      intervalUnit: "month" as const,
      intervalCount: 1,
      anchorDay: 31,
    };
    const feb = advanceDueDate("2026-01-31", schedule);
    expect(feb).toBe("2026-02-28");
    const mar = advanceDueDate(feb, schedule);
    expect(mar).toBe("2026-03-31");
    const apr = advanceDueDate(mar, schedule);
    expect(apr).toBe("2026-04-30");
    const may = advanceDueDate(apr, schedule);
    expect(may).toBe("2026-05-31");

    // Leap year Feb 29
    expect(advanceDueDate("2024-01-31", schedule)).toBe("2024-02-29");
  });

  it("advances every-N-months and leap-day yearly schedules accurately", () => {
    expect(
      advanceDueDate("2026-01-31", {
        intervalUnit: "month",
        intervalCount: 3,
        anchorDay: 31,
      }),
    ).toBe("2026-04-30");

    // Leap-day yearly item: 2024-02-29 -> 2025-02-28 -> ... -> 2028-02-29
    const leapSchedule = {
      intervalUnit: "year" as const,
      intervalCount: 1,
      anchorDay: 29,
    };
    const y2025 = advanceDueDate("2024-02-29", leapSchedule);
    expect(y2025).toBe("2025-02-28");
    const y2026 = advanceDueDate(y2025, leapSchedule);
    expect(y2026).toBe("2026-02-28");
    const y2027 = advanceDueDate(y2026, leapSchedule);
    expect(y2027).toBe("2027-02-28");
    const y2028 = advanceDueDate(y2027, leapSchedule);
    expect(y2028).toBe("2028-02-29");
  });

  it("computes bounded first due date for a usual day of month and rejects dates past 2100", () => {
    expect(computeFirstDueDateForDay("2026-03-10", 25)).toBe("2026-03-25");
    expect(computeFirstDueDateForDay("2026-03-25", 25)).toBe("2026-03-25");
    expect(computeFirstDueDateForDay("2026-03-26", 25)).toBe("2026-04-25");
    expect(computeFirstDueDateForDay("2026-02-20", 31)).toBe("2026-02-28");
    expect(computeFirstDueDateForDay("2026-02-28", 31)).toBe("2026-02-28");
    expect(computeFirstDueDateForDay("2026-01-31", 15)).toBe("2026-02-15");
    // Past 2100 is rejected via advanceDueDate
    expect(() => computeFirstDueDateForDay("2100-12-26", 25)).toThrow(RangeError);
  });

  it("estimates variable bills using only payments in the item's current currency", () => {
    expect(estimateVariableBillMinor([], "EGP", 50000)).toBe(50000);
    expect(
      estimateVariableBillMinor(
        [
          { amountMinor: 40000, currency: "EGP" },
          { amountMinor: 50000, currency: "EGP" },
          { amountMinor: 60000, currency: "EGP" },
        ],
        "EGP",
        30000,
      ),
    ).toBe(50000);

    // Only last 3 qualifying payments are averaged, ignoring 4th and ignoring foreign-currency payments
    expect(
      estimateVariableBillMinor(
        [
          { amountMinor: 100, currency: "USD" }, // ignored: wrong currency
          { amountMinor: 100, currency: "EGP" },
          { amountMinor: 100, currency: "EGP" },
          { amountMinor: 101, currency: "EGP" },
          { amountMinor: 999999, currency: "EGP" },
        ],
        "EGP",
        50,
      ),
    ).toBe(100);

    // Falls back to entered estimate when no payments match the item's currency
    expect(
      estimateVariableBillMinor(
        [{ amountMinor: 50000, currency: "EGP" }],
        "USD",
        9000,
      ),
    ).toBe(9000);

    // Cross-currency confirmed payments use originalAmountMinor when originalCurrency matches
    expect(
      estimateVariableBillMinor(
        [
          {
            amountMinor: 500000,
            currency: "EGP",
            originalAmountMinor: 10000,
            originalCurrency: "USD",
          },
          {
            amountMinor: 520000,
            currency: "EGP",
            originalAmountMinor: 12000,
            originalCurrency: "USD",
          },
        ],
        "USD",
        9000,
      ),
    ).toBe(11000);
  });

  it("computes subscription monthly equivalent, set-aside, and burn totals", () => {
    expect(computeSubscriptionMonthlyEquivalentMinor(12000, "year", 1)).toBe(
      1000,
    );
    expect(computeSubscriptionMonthlyEquivalentMinor(10000, "year", 1)).toBe(
      833,
    );

    const metrics = computeSubscriptionMetrics({
      amountMinor: 12000, // $120.00/year
      currency: "USD",
      homeCurrency: "EGP",
      intervalUnit: "year",
      intervalCount: 1,
      nextDueDate: "2026-10-01",
      lastPaidDate: "2025-10-01",
      createdOn: "2025-10-01",
      todayIso: "2026-03-15", // 5 whole months elapsed
      rateToHome: "50",
    });

    expect(metrics.monthlyEquivalentMinor).toBe(1000); // $10.00/mo
    expect(metrics.monthlyEquivalentHomeMinor).toBe(50000); // 500.00 EGP/mo
    expect(metrics.yearlyEquivalentHomeMinor).toBe(600000); // 6000.00 EGP/yr
    expect(metrics.wholeMonthsElapsed).toBe(5);
    expect(metrics.setAsideMinor).toBe(5000); // $50.00
    expect(metrics.setAsideHomeMinor).toBe(250000); // 2500.00 EGP
    expect(metrics.daysUntilRenewal).toBe(200);

    // Set-aside is capped at the full price even if > 12 months elapsed
    const capped = computeSubscriptionMetrics({
      amountMinor: 12000,
      currency: "USD",
      homeCurrency: "USD",
      intervalUnit: "year",
      intervalCount: 1,
      nextDueDate: "2026-01-01",
      lastPaidDate: "2024-01-01",
      createdOn: "2024-01-01",
      todayIso: "2026-03-15",
      rateToHome: "1",
    });
    expect(capped.setAsideMinor).toBe(12000);
    expect(capped.setAsideHomeMinor).toBe(12000);

    const burn = computeSubscriptionBurnTotals([
      { active: true, currency: "USD", metrics },
      { active: false, currency: "USD", metrics },
    ]);
    expect(burn.monthlyBurnHomeMinor).toBe(50000);
    expect(burn.yearlyBurnHomeMinor).toBe(600000);
    expect(burn.missingRateCurrencies).toEqual([]);

    // Annual 10.00 (1000 minor) must accrue exactly 10.00 after 12 months (single rounding)
    const exact10 = computeSubscriptionMetrics({
      amountMinor: 1000,
      currency: "USD",
      homeCurrency: "EGP",
      intervalUnit: "year",
      intervalCount: 1,
      nextDueDate: "2026-12-01",
      lastPaidDate: "2025-12-01",
      createdOn: "2025-12-01",
      todayIso: "2026-12-01", // 12 whole months elapsed
      rateToHome: "50",
    });
    expect(exact10.setAsideMinor).toBe(1000);
    expect(exact10.setAsideHomeMinor).toBe(50000);
    // Unrounded fraction: (1000 / 12) * 50 = 4166.666... -> 4167 (not 83 * 50 = 4150)
    expect(exact10.monthlyEquivalentHomeMinor).toBe(4167);
  });

  it("computes bill reserve net of wallet balance and allocates wallet once in due-date order", () => {
    expect(computeBillReserveNetOfWallet(30000, 10000)).toBe(20000);
    expect(computeBillReserveNetOfWallet(30000, 35000)).toBe(0);
    expect(computeBillReserveNetOfWallet(30000, null)).toBe(30000);
    expect(computeBillReserveNetOfWallet(null, 10000)).toBeNull();

    // Wallet has 500.00 EGP; two bills of 400.00 EGP each -> first covered (top-up 0), second needs 300.00
    const alloc = allocateWalletBalanceAcrossBills(50000, [
      { id: "b2", nextDueDate: "2026-03-20", expectedInWalletMinor: 40000 },
      { id: "b1", nextDueDate: "2026-03-10", expectedInWalletMinor: 40000 },
      { id: "b3", nextDueDate: "2026-03-15", expectedInWalletMinor: null },
    ]);
    expect(alloc.get("b1")).toEqual({
      id: "b1",
      coveredByWalletMinor: 40000,
      topUpNeededMinor: 0,
    });
    expect(alloc.get("b3")).toEqual({
      id: "b3",
      coveredByWalletMinor: null,
      topUpNeededMinor: null,
    });
    expect(alloc.get("b2")).toEqual({
      id: "b2",
      coveredByWalletMinor: 10000,
      topUpNeededMinor: 30000,
    });
  });

  it("merges and sorts coming-up items with overdue first", () => {
    const items = buildUpcomingItems({
      todayIso: "2026-03-10",
      windowDays: 30,
      recurring: [
        {
          id: "r-bill",
          kind: "bill",
          name: "Internet",
          nextDueDate: "2026-03-08",
          expectedAmountMinor: 40000,
          currency: "EGP",
          homeAmountMinor: 40000,
          defaultAccountId: "w1",
          categoryId: "c1",
          isVariable: false,
          active: true,
        },
        {
          id: "r-sub",
          kind: "subscription",
          name: "LinkedIn",
          nextDueDate: "2026-03-25",
          expectedAmountMinor: 12000,
          currency: "USD",
          homeAmountMinor: 600000,
          defaultAccountId: "cc1",
          categoryId: "c1",
          isVariable: false,
          active: true,
        },
        {
          id: "r-far",
          kind: "bill",
          name: "Far Bill",
          nextDueDate: "2026-06-01",
          expectedAmountMinor: 10000,
          currency: "EGP",
          homeAmountMinor: 10000,
          defaultAccountId: null,
          categoryId: null,
          isVariable: false,
          active: true,
        },
      ],
      creditStatements: [
        {
          accountId: "cc1",
          accountName: "Visa",
          currency: "EGP",
          statementDueDate: "2026-03-20",
          statementDueMinor: 150000,
          homeAmountMinor: 150000,
        },
      ],
      creditPurchases: [],
      certificates: [
        {
          accountId: "cc1",
          accountName: "Visa",
          certificateEndDate: "2026-04-01",
        },
      ],
    });

    expect(items.map((i) => `${i.kind}:${i.date}:${i.overdue}`)).toEqual([
      "bill:2026-03-08:true",
      "credit_statement:2026-03-20:false",
      "subscription:2026-03-25:false",
      "certificate_expiry:2026-04-01:false",
    ]);
    expect(items[3]?.amountMinor).toBeNull();
  });

  it("refuses skipping salary-flagged expected income while allowing other recurring items", () => {
    expect(canSkipRecurringItem({ kind: "income", startsPeriod: true })).toBe(
      false,
    );
    expect(canSkipRecurringItem({ kind: "income", startsPeriod: false })).toBe(
      true,
    );
    expect(canSkipRecurringItem({ kind: "bill", startsPeriod: false })).toBe(
      true,
    );
    expect(
      canSkipRecurringItem({ kind: "subscription", startsPeriod: false }),
    ).toBe(true);

    const upcoming = buildUpcomingItems({
      todayIso: "2026-04-01",
      windowDays: 30,
      recurring: [
        {
          id: "sal-1",
          kind: "income",
          name: "Salary",
          nextDueDate: "2026-04-25",
          expectedAmountMinor: 100000,
          currency: "EGP",
          homeAmountMinor: 100000,
          defaultAccountId: "acc-1",
          categoryId: null,
          isVariable: false,
          startsPeriod: true,
          active: true,
        },
        {
          id: "inc-2",
          kind: "income",
          name: "Freelance",
          nextDueDate: "2026-04-26",
          expectedAmountMinor: 50000,
          currency: "EGP",
          homeAmountMinor: 50000,
          defaultAccountId: "acc-1",
          categoryId: null,
          isVariable: false,
          startsPeriod: false,
          active: true,
        },
      ],
      creditStatements: [],
      creditPurchases: [],
      certificates: [],
    });

    expect(upcoming.find((i) => i.recurringItemId === "sal-1")?.startsPeriod).toBe(
      true,
    );
    expect(upcoming.find((i) => i.recurringItemId === "inc-2")?.startsPeriod).toBe(
      false,
    );
  });
});
