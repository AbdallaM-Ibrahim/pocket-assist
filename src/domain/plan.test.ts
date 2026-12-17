import { describe, expect, it } from "vitest";
import { computeAccountBalanceMinor } from "./accounts";
import { convertMinorUnits } from "./exchange";
import { MAX_AMOUNT_MINOR } from "./money";
import {
  assembleSafeToSpendInputs,
  buildPaydayReceipt,
  computeAffordCheck,
  computeCatchUpAdjustments,
  computeCatchUpSpendingGap,
  computeLateSalaryState,
  computeOverspendGoalDays,
  computePaydayReceiptSafeToSpend,
  computePaydaySalaryContributionMinor,
  computePaydaySpendableBeforeMinor,
  computePaydaySweepAndFloor,
  computePerDayAllowance,
  computePotAndGoalMetrics,
  computeSafeToSpend,
  computeUsualDailySpend,
  computeUsualDailySpendDetailed,
  countBillOccurrencesBefore,
  validateCatchUpNamedSpends,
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
      daysLeft: sts.daysUntilSalary ?? 0,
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

  it("computes late salary flag and bridge days (including expected today and no history)", () => {
    // Expected today: not late yet (daysLate = 0), but bridgeDays is computed when usualDailySpend exists
    expect(
      computeLateSalaryState({
        nextSalaryDate: "2026-03-25",
        todayIso: "2026-03-25",
        safeToSpendMinor: 500_000,
        usualDailySpendMinor: 100_000,
      }),
    ).toEqual({ isLate: false, daysLate: 0, bridgeDays: 5 });

    // No spending history yet: bridgeDays is null even when overdue
    expect(
      computeLateSalaryState({
        nextSalaryDate: "2026-03-25",
        todayIso: "2026-03-28",
        safeToSpendMinor: 550_000,
        usualDailySpendMinor: null,
      }),
    ).toEqual({ isLate: true, daysLate: 3, bridgeDays: null });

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
    expect(metrics.investedTotalMinor).toBe(0);
    expect(metrics.averageMonthlyPotGrowthMinor).toBe(1_200_000);
    expect(metrics.goalProjection).toEqual({
      name: "New home",
      targetAmountMinor: 3_600_000,
      targetDate: "2026-06-01",
      potBalanceMinor: 1_200_000,
      investedTotalMinor: 0,
      progressMinor: 1_200_000,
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

  it("caps payday sweep at MAX_AMOUNT_MINOR and skips sweep when incomplete", () => {
    const capped = computePaydaySweepAndFloor({
      isFirstPeriod: false,
      preSalarySafeToSpendMinor: MAX_AMOUNT_MINOR + 500_000,
      currentPotBalanceMinor: 100_000,
      minimumMonthlySavingMinor: 200_000,
    });
    expect(capped.sweepMinor).toBe(MAX_AMOUNT_MINOR);
    expect(capped.floorMinor).toBe(200_000);

    const skipped = computePaydaySweepAndFloor({
      isFirstPeriod: false,
      preSalarySafeToSpendMinor: 500_000,
      currentPotBalanceMinor: 100_000,
      minimumMonthlySavingMinor: 200_000,
      skipSweep: true,
    });
    expect(skipped.sweepMinor).toBe(0);
    expect(skipped.newPotBalanceMinor).toBe(300_000);
  });

  it("returns no per-day value for 0 or negative days left and handles no salary", () => {
    expect(computePerDayAllowance(1_446_900, 0)).toBeNull();
    expect(computePerDayAllowance(1_446_900, -1)).toBeNull();
    expect(computePerDayAllowance(1_446_900, -10)).toBeNull();
    expect(computePerDayAllowance(1_446_900, null)).toBeNull();
    expect(computePerDayAllowance(1_446_900, 10)).toBe(144_690);

    // Salary expected today: daysUntilSalary = 0, perDayMinor = null
    const onSalaryDay = computeSafeToSpend({
      spendableCashMinor: 500_000,
      potBalanceMinor: 0,
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      todayIso: "2026-03-25",
      nextSalaryDate: "2026-03-25",
    });
    expect(onSalaryDay.daysUntilSalary).toBe(0);
    expect(onSalaryDay.perDayMinor).toBeNull();

    // Salary overdue (negative days): perDayMinor = null
    const overdueSalary = computeSafeToSpend({
      spendableCashMinor: 1_446_900,
      potBalanceMinor: 0,
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      todayIso: "2026-12-17",
      nextSalaryDate: "2026-12-16",
    });
    expect(overdueSalary.daysUntilSalary).toBe(-1);
    expect(overdueSalary.perDayMinor).toBeNull();

    // Afford check on salary day uses a 0-day horizon
    const affordOnSalaryDay = computeAffordCheck({
      amountMinor: 500_000,
      safeToSpendMinor: 500_000,
      perDayMinor: null,
      daysLeft: 0,
      usualDailySpendMinor: 100_000,
    });
    expect(affordOnSalaryDay.verdict).toBe("safe");
    expect(affordOnSalaryDay.projectedLowestMinor).toBe(0);

    // No salary item: daysUntilSalary = null, perDayMinor = null
    const noSalary = computeSafeToSpend({
      spendableCashMinor: 500_000,
      potBalanceMinor: 0,
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      todayIso: "2026-03-25",
      nextSalaryDate: null,
    });
    expect(noSalary.daysUntilSalary).toBeNull();
    expect(noSalary.perDayMinor).toBeNull();
  });

  it("computes goal projection net of withdrawals, preserves progress on invest, and uses floor only before any period", () => {
    // Before any period exists: falls back to configured floor
    const beforePeriods = computePotAndGoalMetrics({
      entries: [],
      periodCount: 0,
      minimumMonthlySavingMinor: 1_000_000,
      goal: {
        name: "Home",
        targetAmountMinor: 3_000_000,
        targetDate: "2026-12-01",
      },
      todayIso: "2026-03-01",
    });
    expect(beforePeriods.averageMonthlyPotGrowthMinor).toBe(1_000_000);
    expect(beforePeriods.goalProjection?.projectedFinishDate).toBe("2026-05-30");

    // Invest entry reduces pot balance, adds to investedTotal, keeps progress & growth intact
    const withInvest = computePotAndGoalMetrics({
      entries: [
        { kind: "floor", amountMinor: 1_000_000 },
        { kind: "invest", amountMinor: -400_000 },
      ],
      periodCount: 1,
      minimumMonthlySavingMinor: 1_000_000,
      goal: {
        name: "Home",
        targetAmountMinor: 3_000_000,
        targetDate: "2026-12-01",
      },
      todayIso: "2026-03-01",
    });
    expect(withInvest.potBalanceMinor).toBe(600_000);
    expect(withInvest.investedTotalMinor).toBe(400_000);
    expect(withInvest.averageMonthlyPotGrowthMinor).toBe(1_000_000);
    expect(withInvest.goalProjection?.progressMinor).toBe(1_000_000);
    expect(withInvest.goalProjection?.remainingMinor).toBe(2_000_000);
    expect(withInvest.goalProjection?.progressPercent).toBe(33);

    // Withdrawals net against contributions; zero growth -> no projected date, behind, no overspend goal days
    const zeroGrowth = computePotAndGoalMetrics({
      entries: [
        { kind: "floor", amountMinor: 1_000_000 },
        { kind: "withdraw", amountMinor: -1_000_000 },
      ],
      periodCount: 1,
      minimumMonthlySavingMinor: 1_000_000,
      goal: {
        name: "Home",
        targetAmountMinor: 3_000_000,
        targetDate: "2026-12-01",
      },
      todayIso: "2026-03-01",
    });
    expect(zeroGrowth.averageMonthlyPotGrowthMinor).toBe(0);
    expect(zeroGrowth.goalProjection?.projectedFinishDate).toBeNull();
    expect(zeroGrowth.goalProjection?.status).toBe("behind");
    expect(
      computeOverspendGoalDays(-100_000, zeroGrowth.averageMonthlyPotGrowthMinor),
    ).toBeNull();
  });

  it("validates catch-up spending gaps and rejects named spends exceeding the gap or referencing unlisted accounts", () => {
    expect(computeCatchUpSpendingGap("cash", 100_000, 70_000)).toBe(BigInt(30_000));
    expect(computeCatchUpSpendingGap("cash", 100_000, 120_000)).toBe(BigInt(0));
    expect(computeCatchUpSpendingGap("credit", 40_000, 65_000)).toBe(BigInt(25_000));
    expect(computeCatchUpSpendingGap("credit", 40_000, 20_000)).toBe(BigInt(0));

    const accounts = [
      {
        accountId: "cash-1",
        type: "cash" as const,
        calculatedBalanceMinor: 100_000,
        enteredBalanceMinor: 80_000, // 20_000 spending gap
      },
    ];
    expect(
      validateCatchUpNamedSpends(accounts, [
        { accountId: "cash-1", amountMinor: 20_000, categoryId: null },
      ]),
    ).toEqual({ ok: true });

    expect(
      validateCatchUpNamedSpends(accounts, [
        { accountId: "cash-1", amountMinor: 20_001, categoryId: null },
      ]),
    ).toEqual({
      ok: false,
      code: "NAMED_SPEND_EXCEEDS_GAP",
      accountId: "cash-1",
    });

    expect(
      validateCatchUpNamedSpends(accounts, [
        { accountId: "other-acc", amountMinor: 1_000, categoryId: null },
      ]),
    ).toEqual({
      ok: false,
      code: "SPEND_ACCOUNT_NOT_IN_LIST",
      accountId: "other-acc",
    });
  });

  it("assembles safe-to-spend inputs from a comprehensive mixed-currency fixture (N4, N5, N10)", () => {
    // Today: 2026-03-10, next salary: 2026-03-25
    const assembled = assembleSafeToSpendInputs({
      homeCurrency: "EGP",
      todayIso: "2026-03-10",
      dailyRates: [{ base: "USD", quote: "EGP", rate: "50" }],
      accounts: [
        // 1. EGP spendable debit: 100,000 EGP
        {
          id: "egp-debit",
          type: "debit",
          currency: "EGP",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 10_000_000,
          customRateToHome: null,
        },
        // 2. USD cash WITH custom rate (48 EGP/USD): $100 -> 4,800 EGP
        {
          id: "usd-custom",
          type: "cash",
          currency: "USD",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 10_000,
          customRateToHome: "48",
        },
        // 3. USD cash WITHOUT custom rate (uses daily 50 EGP/USD): $100 -> 5,000 EGP
        {
          id: "usd-daily",
          type: "cash",
          currency: "USD",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 10_000,
          customRateToHome: null,
        },
        // 4. Excluded account (not spendable): 50,000 EGP -> ignored
        {
          id: "egp-excluded",
          type: "cash",
          currency: "EGP",
          archived: false,
          includeInSpendable: false,
          balanceMinor: 5_000_000,
          customRateToHome: null,
        },
        // 5. Non-spendable wallet for internet bill: holds 300 EGP
        {
          id: "wallet-net",
          type: "wallet",
          currency: "EGP",
          archived: false,
          includeInSpendable: false,
          balanceMinor: 30_000,
          customRateToHome: null,
        },
        // 6. Spendable wallet: holds 200 EGP (counted in spendable, so its bill is reserved in full)
        {
          id: "wallet-spendable",
          type: "wallet",
          currency: "EGP",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 20_000,
          customRateToHome: null,
        },
        // 7. Statement credit card: owes 2,000 EGP
        {
          id: "card-stmt",
          type: "credit",
          currency: "EGP",
          archived: false,
          includeInSpendable: false,
          balanceMinor: 200_000,
          customRateToHome: null,
        },
        // 8. Per-purchase credit card: owes 500 EGP
        {
          id: "card-pp",
          type: "credit",
          currency: "EGP",
          archived: false,
          includeInSpendable: false,
          balanceMinor: 50_000,
          customRateToHome: null,
        },
      ],
      recurringItems: [
        // Salary due 2026-03-25
        {
          id: "sal-1",
          kind: "income",
          active: true,
          startsPeriod: true,
          currency: "EGP",
          expectedAmountMinor: 5_000_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 25,
          nextDueDate: "2026-03-25",
          lastPaidDate: "2026-02-25",
          createdOn: "2026-01-01",
          defaultAccountId: "egp-debit",
        },
        // Wallet-paid bill (non-spendable wallet has 300 EGP, bill is 500 EGP -> reserves 200 EGP)
        {
          id: "bill-wallet",
          kind: "bill",
          active: true,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 50_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 15,
          nextDueDate: "2026-03-15",
          lastPaidDate: null,
          createdOn: "2026-01-01",
          defaultAccountId: "wallet-net",
        },
        // Spendable-wallet bill (wallet is in spendable cash -> reserves full 400 EGP, NOT 200)
        {
          id: "bill-spendable-wallet",
          kind: "bill",
          active: true,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 40_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 18,
          nextDueDate: "2026-03-18",
          lastPaidDate: null,
          createdOn: "2026-01-01",
          defaultAccountId: "wallet-spendable",
        },
        // Overdue bill with 3 unpaid occurrences before 2026-03-25 (Jan 12, Feb 12, Mar 12): 3 * 100 EGP = 300 EGP
        {
          id: "bill-overdue",
          kind: "bill",
          active: true,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 10_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 12,
          nextDueDate: "2026-01-12",
          lastPaidDate: null,
          createdOn: "2025-12-01",
          defaultAccountId: "egp-debit",
        },
        // Paused bill -> ignored
        {
          id: "bill-paused",
          kind: "bill",
          active: false,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 99_900,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 14,
          nextDueDate: "2026-03-14",
          lastPaidDate: null,
          createdOn: "2026-01-01",
          defaultAccountId: "egp-debit",
        },
        // Bill due ON salary date (2026-03-25) -> NOT before salary, so not reserved
        {
          id: "bill-on-salary",
          kind: "bill",
          active: true,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 80_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 25,
          nextDueDate: "2026-03-25",
          lastPaidDate: null,
          createdOn: "2026-01-01",
          defaultAccountId: "egp-debit",
        },
        // Yearly subscription renewing BEFORE salary (2026-03-20): $120/yr, created 2026-02-01 (1 mo accrued = $10)
        // Must reserve full $120 = 6,000 EGP once!
        {
          id: "sub-renewing",
          kind: "subscription",
          active: true,
          startsPeriod: false,
          currency: "USD",
          expectedAmountMinor: 12_000,
          intervalUnit: "year",
          intervalCount: 1,
          anchorDay: 20,
          nextDueDate: "2026-03-20",
          lastPaidDate: null,
          createdOn: "2026-02-01",
          defaultAccountId: "egp-debit",
        },
      ],
    });

    expect(assembled.incomplete).toBe(false);
    expect(assembled.missingRatePairs).toEqual([]);
    // Spendable = 100,000 + 4,800 + 5,000 + 200 (spendable wallet) = 110,000 EGP = 11,000,000 minor
    expect(assembled.spendableCashMinor).toBe(11_000_000);
    // Credit owed = 2,000 + 500 = 2,500 EGP = 250,000 minor
    expect(assembled.creditOwedMinor).toBe(250_000);
    // Bills = 200 (net wallet) + 400 (spendable wallet full) + 300 (3x overdue) = 900 EGP = 90,000 minor
    expect(assembled.billsReservedMinor).toBe(90_000);
    // Subscription renewing before salary = full $120 * 50 = 6,000 EGP = 600,000 minor
    expect(assembled.setAsidesMinor).toBe(600_000);

    // Now test missing rate case (EUR spendable account with no EUR->EGP rate)
    const withMissingRate = assembleSafeToSpendInputs({
      homeCurrency: "EGP",
      todayIso: "2026-03-10",
      dailyRates: [],
      accounts: [
        {
          id: "eur-cash",
          type: "cash",
          currency: "EUR",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 10_000,
          customRateToHome: null,
        },
      ],
      recurringItems: [],
    });
    expect(withMissingRate.incomplete).toBe(true);
    expect(withMissingRate.missingRatePairs).toEqual(["EUR->EGP"]);
    expect(withMissingRate.spendableCashMinor).toBe(0);
  });

  it("computes bill reserve occurrence counts arithmetically with no 120-occurrence cap (N8)", () => {
    // Monthly bill unpaid from 2016-01-15 with cutoff 2026-03-15 -> 122 occurrences (Jan 2016 .. Feb 2026)
    expect(
      countBillOccurrencesBefore("2016-01-15", "2026-03-15", {
        intervalUnit: "month",
        intervalCount: 1,
        anchorDay: 15,
      }),
    ).toBe(122);

    const assembled = assembleSafeToSpendInputs({
      homeCurrency: "EGP",
      todayIso: "2026-03-01",
      dailyRates: [],
      accounts: [
        {
          id: "debit-1",
          type: "debit",
          currency: "EGP",
          archived: false,
          includeInSpendable: true,
          balanceMinor: 500_000,
          customRateToHome: null,
        },
      ],
      recurringItems: [
        {
          id: "sal-1",
          kind: "income",
          active: true,
          startsPeriod: true,
          currency: "EGP",
          expectedAmountMinor: 100_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 15,
          nextDueDate: "2026-03-15",
          lastPaidDate: "2026-02-15",
          createdOn: "2016-01-01",
          defaultAccountId: "debit-1",
        },
        {
          id: "bill-122",
          kind: "bill",
          active: true,
          startsPeriod: false,
          currency: "EGP",
          expectedAmountMinor: 1_000,
          intervalUnit: "month",
          intervalCount: 1,
          anchorDay: 15,
          nextDueDate: "2016-01-15",
          lastPaidDate: null,
          createdOn: "2016-01-01",
          defaultAccountId: "debit-1",
        },
      ],
    });
    expect(assembled.billsReservedMinor).toBe(122_000);
  });

  it("marks usual daily spend incomplete when a sample has a missing exchange rate (N2)", () => {
    const res = computeUsualDailySpendDetailed({
      samples: [
        { occurredOn: "2026-03-05", spendHomeMinor: 1000 },
        { occurredOn: "2026-03-06", spendHomeMinor: null, missingRatePair: "USD->EGP" },
      ],
      earliestHistoryDate: "2026-03-01",
      todayIso: "2026-03-10",
    });
    expect(res.incomplete).toBe(true);
    expect(res.usualDailySpendMinor).toBeNull();
    expect(res.missingRatePairs).toEqual(["USD->EGP"]);
  });

  it("returns an afford check breakdown whose four lines add up exactly", () => {
    const cases = [
      // Safe
      {
        amountMinor: 1_200_000,
        safeToSpendMinor: 3_247_848,
        perDayMinor: 108_262,
        daysLeft: 30,
        usualDailySpendMinor: 58_826,
      },
      // Tight
      {
        amountMinor: 3_100_000,
        safeToSpendMinor: 3_247_848,
        perDayMinor: 108_262,
        daysLeft: 30,
        usualDailySpendMinor: 58_826,
      },
      // Short
      {
        amountMinor: 3_300_000,
        safeToSpendMinor: 3_247_848,
        perDayMinor: 108_262,
        daysLeft: 30,
        usualDailySpendMinor: 58_826,
      },
      // Zero days left
      {
        amountMinor: 500_000,
        safeToSpendMinor: 800_000,
        perDayMinor: null,
        daysLeft: 0,
        usualDailySpendMinor: 50_000,
      },
    ];

    for (const c of cases) {
      const res = computeAffordCheck(c);
      expect(res.safeToSpendMinor).toBe(c.safeToSpendMinor);
      expect(res.purchaseMinor).toBe(c.amountMinor);
      expect(res.daysLeft).toBe(Math.max(0, c.daysLeft));
      expect(res.usualSpendingUntilSalaryMinor).toBe(
        res.dailySpendUsedMinor * res.daysLeft,
      );
      expect(
        res.safeToSpendMinor -
          res.purchaseMinor -
          res.usualSpendingUntilSalaryMinor,
      ).toBe(res.projectedLowestMinor);
    }
  });

  it("computes payday receipt lines that sum exactly to safe-to-spend after salary", () => {
    // Period 1 (no sweep): spendable cash before = 14,518.48, pot = 0, salary = 24,750.00
    const before1 = computePaydaySpendableBeforeMinor({
      preSpendableCashMinor: 1_451_848,
      prePotBalanceMinor: 0,
      sweepMinor: 0,
    });
    expect(before1).toBe(1_451_848);
    expect(
      computePaydayReceiptSafeToSpend({
        spendableBeforeMinor: before1,
        salaryAmountHomeMinor: 2_475_000,
        billsReservedMinor: 67_000,
        creditOwedMinor: 92_000,
        setAsidesMinor: 120_000,
        savingMinor: 400_000,
      }),
    ).toBe(3_247_848);

    // Period 2 (with positive sweep): preCash = 20,000, prePot = 4,000, preBills = 1,000 -> preSafe = 15,000 swept
    const before2 = computePaydaySpendableBeforeMinor({
      preSpendableCashMinor: 2_000_000,
      prePotBalanceMinor: 400_000,
      sweepMinor: 1_500_000,
    });
    expect(before2).toBe(100_000);
    // postCash = 45,000, postPot = 4,000 + 15,000 + 4,000 = 23,000, postBills = 1,500, postCredit = 0, postSetAsides = 1,000
    // postSafeToSpend = 45,000 - 23,000 - 1,500 - 1,000 = 19,500
    expect(
      computePaydayReceiptSafeToSpend({
        spendableBeforeMinor: before2,
        salaryAmountHomeMinor: 2_500_000,
        billsReservedMinor: 150_000,
        creditOwedMinor: 0,
        setAsidesMinor: 100_000,
        savingMinor: 400_000,
      }),
    ).toBe(1_950_000);
  });

  it("builds payday receipt from snapshot with FX rounding delta, edited-saving consistency, and legacy derivation", () => {
    // Case 1: USD 0.04 already held + USD 0.04 salary at 50.125 -> total 4.01 EGP (401 minor)
    const preCash = convertMinorUnits(4, "USD", "EGP", "50.125"); // 201
    const postCash = convertMinorUnits(8, "USD", "EGP", "50.125"); // 401
    expect(preCash).toBe(201);
    expect(postCash).toBe(401);

    const spendableBefore = computePaydaySpendableBeforeMinor({
      preSpendableCashMinor: preCash,
      prePotBalanceMinor: 0,
      sweepMinor: 0,
    });
    const salaryContribution = computePaydaySalaryContributionMinor({
      preSpendableCashMinor: preCash,
      postSpendableCashMinor: postCash,
    });
    expect(salaryContribution).toBe(200);

    const fxReceipt = buildPaydayReceipt({
      spendableBeforeMinor: spendableBefore,
      salaryAmountHomeMinor: salaryContribution,
      salaryOriginalAmountMinor: 4,
      salaryOriginalCurrency: "USD",
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      savingMinor: 0,
      sweptMinor: 0,
      safeToSpendAfterMinor: postCash,
      safeToSpendAfterIncomplete: false,
    });
    expect(fxReceipt.spendableBeforeMinor).toBe(201);
    expect(fxReceipt.salaryAmountHomeMinor).toBe(200);
    expect(fxReceipt.salaryOriginalAmountMinor).toBe(4);
    expect(fxReceipt.salaryOriginalCurrency).toBe("USD");
    expect(
      computePaydayReceiptSafeToSpend({
        spendableBeforeMinor: fxReceipt.spendableBeforeMinor!,
        salaryAmountHomeMinor: fxReceipt.salaryAmountHomeMinor,
        billsReservedMinor: fxReceipt.billsReservedMinor,
        creditOwedMinor: fxReceipt.creditOwedMinor,
        setAsidesMinor: fxReceipt.setAsidesMinor,
        savingMinor: fxReceipt.savingMinor,
      }),
    ).toBe(401);

    // Case 2: salary 1000, opening 100, saving 200 -> safeToSpendAfter = 900.
    // Even after live salary tx is edited to 1200, changing saving to 300 keeps snapshot
    // at salary 1000, opening 100, saving 300, safeToSpendAfter = 800.
    const editedSavingReceipt = buildPaydayReceipt({
      spendableBeforeMinor: 10_000,
      salaryAmountHomeMinor: 100_000,
      billsReservedMinor: 0,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      savingMinor: 30_000,
      sweptMinor: 0,
      safeToSpendAfterMinor: 80_000,
      safeToSpendAfterIncomplete: false,
    });
    expect(
      computePaydayReceiptSafeToSpend({
        spendableBeforeMinor: editedSavingReceipt.spendableBeforeMinor!,
        salaryAmountHomeMinor: editedSavingReceipt.salaryAmountHomeMinor,
        billsReservedMinor: editedSavingReceipt.billsReservedMinor,
        creditOwedMinor: editedSavingReceipt.creditOwedMinor,
        setAsidesMinor: editedSavingReceipt.setAsidesMinor,
        savingMinor: editedSavingReceipt.savingMinor,
      }),
    ).toBe(editedSavingReceipt.safeToSpendAfterMinor);

    // Case 3: legacy snapshot with no stored spendableBeforeMinor
    const legacyComplete = buildPaydayReceipt({
      spendableBeforeMinor: null,
      salaryAmountHomeMinor: 100_000,
      billsReservedMinor: 20_000,
      creditOwedMinor: 5_000,
      setAsidesMinor: 5_000,
      savingMinor: 20_000,
      sweptMinor: 0,
      safeToSpendAfterMinor: 60_000,
      safeToSpendAfterIncomplete: false,
    });
    expect(legacyComplete.spendableBeforeMinor).toBe(10_000);
    expect(
      computePaydayReceiptSafeToSpend({
        spendableBeforeMinor: legacyComplete.spendableBeforeMinor!,
        salaryAmountHomeMinor: legacyComplete.salaryAmountHomeMinor,
        billsReservedMinor: legacyComplete.billsReservedMinor,
        creditOwedMinor: legacyComplete.creditOwedMinor,
        setAsidesMinor: legacyComplete.setAsidesMinor,
        savingMinor: legacyComplete.savingMinor,
      }),
    ).toBe(60_000);

    // Legacy incomplete snapshot still omits spendableBeforeMinor
    const legacyIncomplete = buildPaydayReceipt({
      spendableBeforeMinor: null,
      salaryAmountHomeMinor: 100_000,
      billsReservedMinor: 20_000,
      creditOwedMinor: 0,
      setAsidesMinor: 0,
      savingMinor: 20_000,
      sweptMinor: 0,
      safeToSpendAfterMinor: 60_000,
      safeToSpendAfterIncomplete: true,
    });
    expect(legacyIncomplete.spendableBeforeMinor).toBeNull();
  });

  it("rejects catch-up named spends that exceed a credit account's spending gap (100 -> 150 owed with 70 named)", () => {
    const accounts = [
      {
        accountId: "cc-1",
        type: "credit" as const,
        calculatedBalanceMinor: 10_000, // 100.00 owed
        enteredBalanceMinor: 15_000, // 150.00 owed -> spending gap is 50.00
      },
    ];
    expect(computeCatchUpSpendingGap("credit", 10_000, 15_000)).toBe(
      BigInt(5_000),
    );
    expect(
      validateCatchUpNamedSpends(accounts, [
        { accountId: "cc-1", amountMinor: 7_000, categoryId: "cat-1" },
      ]),
    ).toEqual({
      ok: false,
      code: "NAMED_SPEND_EXCEEDS_GAP",
      accountId: "cc-1",
    });
    // Valid split <= 50.00 passes and leaves remaining gap as Untracked
    expect(
      validateCatchUpNamedSpends(accounts, [
        { accountId: "cc-1", amountMinor: 3_000, categoryId: "cat-1" },
      ]),
    ).toEqual({ ok: true });
    expect(
      computeCatchUpAdjustments(accounts, [
        { accountId: "cc-1", amountMinor: 3_000, categoryId: "cat-1" },
      ]),
    ).toEqual([{ accountId: "cc-1", adjustmentAmountMinor: 2_000 }]);
  });
});
