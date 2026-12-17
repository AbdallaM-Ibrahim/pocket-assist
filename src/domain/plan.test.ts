import { describe, expect, it } from "vitest";
import { computeAccountBalanceMinor } from "./accounts";
import {
  computeAffordCheck,
  computeCatchUpAdjustments,
  computeLateSalaryState,
  computeOverspendGoalDays,
  computePaydaySweepAndFloor,
  computePotAndGoalMetrics,
  computeSafeToSpend,
  computeUsualDailySpend,
} from "./plan";

describe("plan domain rules (Milestone 4)", () => {
  it("computes safe-to-spend, breakdown, and per-day allowance accurately", () => {
    const result = computeSafeToSpend({
      spendableCashMinor: 5_000_000, // 50,000.00 EGP
      potBalanceMinor: 1_000_000, // 10,000.00 EGP
      billsReservedMinor: 400_000, // 4,000.00 EGP
      creditOwedMinor: 1_200_000, // 12,000.00 EGP
      setAsidesMinor: 200_000, // 2,000.00 EGP
      todayIso: "2026-03-10",
      nextSalaryDate: "2026-03-30", // 20 days
    });

    expect(result.safeToSpendMinor).toBe(2_200_000); // 22,000.00 EGP
    expect(result.daysUntilSalary).toBe(20);
    expect(result.perDayMinor).toBe(110_000); // 1,100.00 EGP/day
    expect(result.breakdown).toEqual({
      spendableCashMinor: 5_000_000,
      potBalanceMinor: 1_000_000,
      billsReservedMinor: 400_000,
      creditOwedMinor: 1_200_000,
      setAsidesMinor: 200_000,
    });
  });

  it("prevents the real failure case: big savings purchase while a card statement is due before salary", () => {
    // User has 40,000 EGP in debit, 10,000 in pot, 18,000 owed on credit card due before salary,
    // 2,000 in bills, 0 set-asides -> safe-to-spend = 10,000 EGP.
    // Trying to buy 15,000 EGP of gold from spendable cash before salary is SHORT by 5,000 EGP!
    const sts = computeSafeToSpend({
      spendableCashMinor: 4_000_000,
      potBalanceMinor: 1_000_000,
      billsReservedMinor: 200_000,
      creditOwedMinor: 1_800_000,
      setAsidesMinor: 0,
      todayIso: "2026-03-15",
      nextSalaryDate: "2026-03-25", // 10 days
    });
    expect(sts.safeToSpendMinor).toBe(1_000_000); // 10,000 EGP

    const goldCheck = computeAffordCheck({
      amountMinor: 1_500_000, // 15,000 EGP
      safeToSpendMinor: sts.safeToSpendMinor,
      perDayMinor: sts.perDayMinor,
      daysLeft: sts.daysUntilSalary,
      usualDailySpendMinor: 50_000, // 500 EGP/day
    });
    expect(goldCheck.verdict).toBe("short");
    expect(goldCheck.afterPurchaseMinor).toBe(-500_000);
    expect(goldCheck.projectedLowestMinor).toBe(-1_000_000);
  });

  it("computes afford check safe, tight, and short verdicts (with per-day fallback)", () => {
    // Safe: 10000 - 2000 - 500*10 = 3000 >= 0
    expect(
      computeAffordCheck({
        amountMinor: 200_000,
        safeToSpendMinor: 1_000_000,
        perDayMinor: 100_000,
        daysLeft: 10,
        usualDailySpendMinor: 50_000,
      }),
    ).toMatchObject({ verdict: "safe", projectedLowestMinor: 300_000 });

    // Tight: 10000 - 7000 = 3000 >= 0, but 3000 - 500*10 = -2000 < 0
    expect(
      computeAffordCheck({
        amountMinor: 700_000,
        safeToSpendMinor: 1_000_000,
        perDayMinor: 100_000,
        daysLeft: 10,
        usualDailySpendMinor: 50_000,
      }),
    ).toMatchObject({ verdict: "tight", projectedLowestMinor: -200_000 });

    // Unknown usual daily spend falls back to perDayMinor
    expect(
      computeAffordCheck({
        amountMinor: 200_000,
        safeToSpendMinor: 1_000_000,
        perDayMinor: 100_000,
        daysLeft: 10,
        usualDailySpendMinor: null,
      }),
    ).toMatchObject({
      verdict: "tight",
      dailySpendUsedMinor: 100_000,
      projectedLowestMinor: -200_000,
    });
  });

  it("computes usual daily spend requiring at least 7 days of history", () => {
    expect(
      computeUsualDailySpend({
        samples: [{ occurredOn: "2026-03-10", spendHomeMinor: 100_000 }],
        earliestHistoryDate: "2026-03-05", // 6 days inclusive
        todayIso: "2026-03-10",
      }),
    ).toBeNull();

    // Exactly 7 days inclusive (Mar 4..Mar 10), total 70,000 -> 10,000/day
    expect(
      computeUsualDailySpend({
        samples: [
          { occurredOn: "2026-03-04", spendHomeMinor: 30_000 },
          { occurredOn: "2026-03-10", spendHomeMinor: 40_000 },
        ],
        earliestHistoryDate: "2026-03-04",
        todayIso: "2026-03-10",
      }),
    ).toBe(10_000);
  });

  it("computes late salary flag and bridge days", () => {
    expect(
      computeLateSalaryState({
        nextSalaryDate: "2026-03-25",
        todayIso: "2026-03-25",
        safeToSpendMinor: 500_000,
        usualDailySpendMinor: 100_000,
      }),
    ).toEqual({ isLate: false, daysLate: 0, bridgeDays: null });

    expect(
      computeLateSalaryState({
        nextSalaryDate: "2026-03-25",
        todayIso: "2026-03-28",
        safeToSpendMinor: 550_000,
        usualDailySpendMinor: 100_000,
      }),
    ).toEqual({ isLate: true, daysLate: 3, bridgeDays: 5 });

    expect(
      computeLateSalaryState({
        nextSalaryDate: "2026-03-25",
        todayIso: "2026-03-28",
        safeToSpendMinor: -20_000,
        usualDailySpendMinor: 100_000,
      }),
    ).toEqual({ isLate: true, daysLate: 3, bridgeDays: 0 });
  });

  it("handles payday sweep (no sweep on first period; clamps negative sweep at pot floor 0)", () => {
    // First period: no sweep even with positive leftover
    expect(
      computePaydaySweepAndFloor({
        isFirstPeriod: true,
        preSalarySafeToSpendMinor: 300_000,
        currentPotBalanceMinor: 0,
        minimumMonthlySavingMinor: 1_000_000,
      }),
    ).toEqual({
      sweepMinor: 0,
      floorMinor: 1_000_000,
      newPotBalanceMinor: 1_000_000,
    });

    // Second period: positive sweep adds to pot
    expect(
      computePaydaySweepAndFloor({
        isFirstPeriod: false,
        preSalarySafeToSpendMinor: 250_000,
        currentPotBalanceMinor: 1_000_000,
        minimumMonthlySavingMinor: 1_000_000,
      }),
    ).toEqual({
      sweepMinor: 250_000,
      floorMinor: 1_000_000,
      newPotBalanceMinor: 2_250_000,
    });

    // Negative leftover > pot balance: pot never drops below 0 before adding floor
    expect(
      computePaydaySweepAndFloor({
        isFirstPeriod: false,
        preSalarySafeToSpendMinor: -500_000,
        currentPotBalanceMinor: 200_000,
        minimumMonthlySavingMinor: 1_000_000,
      }),
    ).toEqual({
      sweepMinor: -200_000,
      floorMinor: 1_000_000,
      newPotBalanceMinor: 1_000_000,
    });
  });

  it("computes pot growth, goal projection, and overspend cost in goal days", () => {
    const metrics = computePotAndGoalMetrics({
      entries: [
        { kind: "floor", amountMinor: 1_000_000 },
        { kind: "sweep", amountMinor: 200_000 },
      ],
      periodCount: 1,
      minimumMonthlySavingMinor: 1_000_000,
      goal: {
        name: "New home",
        targetAmountMinor: 3_600_000,
        targetDate: "2026-06-01",
      },
      todayIso: "2026-03-01",
    });

    expect(metrics.potBalanceMinor).toBe(1_200_000);
    expect(metrics.averageMonthlyPotGrowthMinor).toBe(1_200_000);
    expect(metrics.goalProjection).toEqual({
      name: "New home",
      targetAmountMinor: 3_600_000,
      targetDate: "2026-06-01",
      potBalanceMinor: 1_200_000,
      remainingMinor: 2_400_000,
      progressPercent: 33,
      projectedFinishDate: "2026-04-30", // 60 days after 2026-03-01
      status: "on_track",
    });

    // Overspend 100,000 at 1,200,000/month (40,000/day) -> ceil(2.5) = 3 goal days
    expect(computeOverspendGoalDays(-100_000, 1_200_000)).toBe(3);
    expect(computeOverspendGoalDays(0, 1_200_000)).toBeNull();
  });

  it("computes catch-up adjustments for both non-credit and credit accounts with named spends", () => {
    const adjustments = computeCatchUpAdjustments(
      [
        {
          accountId: "cash-1",
          type: "cash",
          calculatedBalanceMinor: 100_000,
          enteredBalanceMinor: 70_000, // 30,000 lower
        },
        {
          accountId: "debit-1",
          type: "debit",
          calculatedBalanceMinor: 50_000,
          enteredBalanceMinor: 65_000, // 15,000 higher
        },
        {
          accountId: "card-1",
          type: "credit",
          calculatedBalanceMinor: 40_000,
          enteredBalanceMinor: 60_000, // owes 20,000 more
        },
      ],
      [
        { accountId: "cash-1", amountMinor: 20_000, categoryId: "cat-food" },
        { accountId: "card-1", amountMinor: 5_000, categoryId: "cat-shop" },
      ],
    );

    expect(adjustments).toEqual([
      { accountId: "cash-1", adjustmentAmountMinor: -10_000 },
      { accountId: "debit-1", adjustmentAmountMinor: 15_000 },
      { accountId: "card-1", adjustmentAmountMinor: 15_000 },
    ]);

    // Verify applying named spends + adjustments yields the exact entered balances
    const cashAfter = computeAccountBalanceMinor(
      { id: "cash-1", type: "cash", openingBalanceMinor: 100_000 },
      [
        {
          accountId: "cash-1",
          destinationAccountId: null,
          type: "expense",
          amountMinor: 20_000,
          destinationAmountMinor: null,
        },
        {
          accountId: "cash-1",
          destinationAccountId: null,
          type: "adjustment",
          amountMinor: -10_000,
          destinationAmountMinor: null,
        },
      ],
    );
    expect(cashAfter).toBe(70_000);

    const cardAfter = computeAccountBalanceMinor(
      { id: "card-1", type: "credit", openingBalanceMinor: 40_000 },
      [
        {
          accountId: "card-1",
          destinationAccountId: null,
          type: "expense",
          amountMinor: 5_000,
          destinationAmountMinor: null,
        },
        {
          accountId: "card-1",
          destinationAccountId: null,
          type: "adjustment",
          amountMinor: 15_000,
          destinationAmountMinor: null,
        },
      ],
    );
    expect(cardAfter).toBe(60_000);
  });
});
