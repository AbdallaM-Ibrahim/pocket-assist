import { describe, expect, it } from "vitest";
import { getIsoWeekBounds, getIsoWeekKey, getMonthEndPoints } from "./dates";
import {
  computeCategorySpending,
  computeGoalWhatIfProjection,
  computeNetWorthHistory,
  computeSavingsRateByPeriod,
  computeStreak,
  computeWeeklyRecap,
  GOAL_MILESTONES,
  selectPendingMilestone,
  STREAK_MILESTONES,
  type InsightsTransactionInput,
} from "./insights";

function makeTx(
  overrides: Partial<InsightsTransactionInput> & {
    id: string;
    occurredOn: string;
    amountMinor: number;
  },
): InsightsTransactionInput {
  return {
    accountId: "acc-1",
    accountType: "debit",
    type: "expense",
    currency: "EGP",
    amountHomeMinor: overrides.amountMinor,
    categoryId: "cat-food",
    categoryName: "Food",
    categoryIsSystem: false,
    destinationAccountId: null,
    destinationAmountMinor: null,
    ...overrides,
  };
}

describe("ISO week and month-end helpers", () => {
  it("computes ISO week bounds across year boundaries", () => {
    // 2026-01-01 is Thursday -> 2026-W01 (Mon 2025-12-29 .. Sun 2026-01-04)
    const jan1 = getIsoWeekBounds("2026-01-01");
    expect(jan1.weekKey).toBe("2026-W01");
    expect(jan1.isoWeekday).toBe(4);
    expect(jan1.mondayIso).toBe("2025-12-29");
    expect(jan1.sundayIso).toBe("2026-01-04");

    // 2025-12-28 is Sunday -> 2025-W52
    expect(getIsoWeekKey("2025-12-28")).toBe("2025-W52");
    // 2025-12-29 is Monday -> 2026-W01
    expect(getIsoWeekKey("2025-12-29")).toBe("2026-W01");
  });

  it("computes month-end points stopping at earliest date", () => {
    expect(getMonthEndPoints("2026-05-15", 12, "2026-03-04")).toEqual([
      "2026-03-31",
      "2026-04-30",
      "2026-05-15",
    ]);
    expect(getMonthEndPoints("2026-05-15", 3, "2024-01-01")).toEqual([
      "2026-03-31",
      "2026-04-30",
      "2026-05-15",
    ]);
  });
});

describe("computeCategorySpending", () => {
  it("compares current period against average of up to 3 previous periods, keeps Untracked separate, excludes transfers", () => {
    const periods = [
      { id: "p1", startDate: "2026-01-01" },
      { id: "p2", startDate: "2026-02-01" },
      { id: "p3", startDate: "2026-03-01" },
    ];
    const transactions: InsightsTransactionInput[] = [
      // Period 1 (Jan): Food 10000, Transport 4000
      makeTx({ id: "t1", occurredOn: "2026-01-10", amountMinor: 10000 }),
      makeTx({
        id: "t2",
        occurredOn: "2026-01-15",
        amountMinor: 4000,
        categoryId: "cat-trans",
        categoryName: "Transport",
      }),
      // Period 2 (Feb): Food 20000, Untracked catch-up adjustment -2000 on debit (2000 spend)
      makeTx({ id: "t3", occurredOn: "2026-02-10", amountMinor: 20000 }),
      makeTx({
        id: "t4",
        occurredOn: "2026-02-20",
        type: "adjustment",
        amountMinor: -2000,
        amountHomeMinor: -2000,
        categoryId: "cat-untracked",
        categoryName: "Untracked",
        categoryIsSystem: true,
      }),
      // Period 3 (Mar, current): Food 18000, Transport 6000, Untracked -6000 (6000 spend), Transfer 50000 (excluded)
      makeTx({ id: "t5", occurredOn: "2026-03-05", amountMinor: 18000 }),
      makeTx({
        id: "t6",
        occurredOn: "2026-03-08",
        amountMinor: 6000,
        categoryId: "cat-trans",
        categoryName: "Transport",
      }),
      makeTx({
        id: "t7",
        occurredOn: "2026-03-10",
        type: "adjustment",
        amountMinor: -6000,
        amountHomeMinor: -6000,
        categoryId: "cat-untracked",
        categoryName: "Untracked",
        categoryIsSystem: true,
      }),
      makeTx({
        id: "t8",
        occurredOn: "2026-03-11",
        type: "transfer",
        amountMinor: 50000,
        categoryId: null,
        categoryName: null,
        destinationAccountId: "acc-2",
      }),
    ];

    const result = computeCategorySpending({
      transactions,
      periods,
      todayIso: "2026-03-15",
      earliestHistoryDate: "2026-01-10",
      untrackedCategoryId: "cat-untracked",
    });

    expect(result.window).toEqual({
      id: "p3",
      from: "2026-03-01",
      to: "2026-03-15",
      isFallback30Days: false,
    });
    expect(result.previousPeriodCount).toBe(2);
    expect(result.totalSpentMinor).toBe(30000); // 18000 + 6000 + 6000
    expect(result.rows).toHaveLength(3);

    // Food: 18000 (60%), prev avg (10000 + 20000) / 2 = 15000, delta +3000 (+20%)
    expect(result.rows[0]).toMatchObject({
      categoryId: "cat-food",
      currentMinor: 18000,
      sharePercent: 60,
      previousAverageMinor: 15000,
      deltaMinor: 3000,
      deltaPercent: 20,
      isUntracked: false,
    });

    // Transport: 6000 (20%), prev avg (4000 + 0) / 2 = 2000, delta +4000 (+200%)
    expect(result.rows[1]).toMatchObject({
      categoryId: "cat-trans",
      currentMinor: 6000,
      sharePercent: 20,
      previousAverageMinor: 2000,
      deltaMinor: 4000,
      deltaPercent: 200,
      isUntracked: false,
    });

    // Untracked always placed as its own row at the end: 6000 (20%), prev avg (0 + 2000) / 2 = 1000
    expect(result.rows[2]).toMatchObject({
      categoryId: "cat-untracked",
      isUntracked: true,
      currentMinor: 6000,
      sharePercent: 20,
      previousAverageMinor: 1000,
      deltaMinor: 5000,
      deltaPercent: 500,
    });
  });

  it("falls back to last 30 days when no periods exist", () => {
    const result = computeCategorySpending({
      transactions: [
        makeTx({ id: "t1", occurredOn: "2026-03-10", amountMinor: 5000 }),
      ],
      periods: [],
      todayIso: "2026-03-15",
      earliestHistoryDate: "2026-03-10",
      untrackedCategoryId: "cat-u",
    });
    expect(result.window.isFallback30Days).toBe(true);
    expect(result.window.from).toBe("2026-02-14");
    expect(result.window.to).toBe("2026-03-15");
    expect(result.previousPeriodCount).toBe(0);
    expect(result.rows[0].previousAverageMinor).toBeNull();
  });
});

describe("computeSavingsRateByPeriod", () => {
  it("computes income, spending, saved (excluding invest), and savings rate % for up to 6 periods", () => {
    const periods = [
      { id: "p1", startDate: "2026-01-01" },
      { id: "p2", startDate: "2026-02-01" },
    ];
    const transactions: InsightsTransactionInput[] = [
      makeTx({
        id: "inc1",
        type: "income",
        occurredOn: "2026-01-01",
        amountMinor: 100000,
        categoryId: "cat-sal",
        categoryName: "Salary",
      }),
      makeTx({ id: "exp1", occurredOn: "2026-01-10", amountMinor: 60000 }),
      makeTx({
        id: "inc2",
        type: "income",
        occurredOn: "2026-02-01",
        amountMinor: 100000,
        categoryId: "cat-sal",
        categoryName: "Salary",
      }),
      makeTx({ id: "exp2", occurredOn: "2026-02-10", amountMinor: 50000 }),
    ];
    const potEntries = [
      { id: "pe1", kind: "floor" as const, amountMinor: 20000, occurredOn: "2026-01-01", periodId: "p1" },
      { id: "pe2", kind: "manual" as const, amountMinor: 5000, occurredOn: "2026-01-15", periodId: null },
      { id: "pe3", kind: "withdraw" as const, amountMinor: -3000, occurredOn: "2026-01-20", periodId: null },
      // Invest must NOT reduce saved!
      { id: "pe4", kind: "invest" as const, amountMinor: -10000, occurredOn: "2026-01-25", periodId: null },
      { id: "pe5", kind: "sweep" as const, amountMinor: 8000, occurredOn: "2026-02-01", periodId: "p2" },
      { id: "pe6", kind: "floor" as const, amountMinor: 20000, occurredOn: "2026-02-01", periodId: "p2" },
    ];

    const rows = computeSavingsRateByPeriod({
      periods,
      transactions,
      potEntries,
      todayIso: "2026-02-20",
    });

    expect(rows).toEqual([
      {
        periodId: "p1",
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        incomeMinor: 100000,
        spendingMinor: 60000,
        savedMinor: 22000, // 20000 + 5000 - 3000 (invest excluded)
        savingsRatePercent: 22,
      },
      {
        periodId: "p2",
        startDate: "2026-02-01",
        endDate: "2026-02-20",
        incomeMinor: 100000,
        spendingMinor: 50000,
        savedMinor: 28000, // 8000 + 20000
        savingsRatePercent: 28,
      },
    ]);
  });
});

describe("computeNetWorthHistory", () => {
  it("walks back from today's balances + invested total through transactions at today's rates", () => {
    // Today is 2026-03-15.
    // Accounts today:
    // - debit (EGP): balance 120000
    // - usd (USD, custom rate 50): balance 1000 (= 50000 EGP)
    // - credit (EGP): owed 10000
    // Invested total today: 20000 (one invest entry on 2026-03-05)
    // Today net worth = 120000 + 50000 - 10000 + 20000 = 180000.
    //
    // Transactions after 2026-02-28 (i.e. in March):
    // - 2026-03-01: income +50000 on debit
    // - 2026-03-05: expense 10000 on credit (increased owed by 10000)
    // - 2026-03-05: pot invest -20000 (added 20000 to invested)
    // - 2026-03-10: cross-currency transfer 20000 EGP from debit -> 400 USD to usd
    //
    // Walking back to 2026-02-28:
    // - debit: 120000 - 50000 + 20000 = 90000
    // - usd: 1000 - 400 = 600 (= 30000 EGP at rate 50)
    // - credit: 10000 - 10000 = 0
    // - invested: 20000 - 20000 = 0
    // Feb 28 net worth = 90000 + 30000 - 0 + 0 = 120000.
    const history = computeNetWorthHistory({
      accounts: [
        { id: "debit", type: "debit", currency: "EGP", balanceMinor: 120000, customRateToHome: null },
        { id: "usd", type: "cash", currency: "USD", balanceMinor: 1000, customRateToHome: "50" },
        { id: "card", type: "credit", currency: "EGP", balanceMinor: 10000, customRateToHome: null },
      ],
      transactions: [
        {
          accountId: "debit",
          type: "income",
          amountMinor: 50000,
          occurredOn: "2026-03-01",
          destinationAccountId: null,
          destinationAmountMinor: null,
        },
        {
          accountId: "card",
          type: "expense",
          amountMinor: 10000,
          occurredOn: "2026-03-05",
          destinationAccountId: null,
          destinationAmountMinor: null,
        },
        {
          accountId: "debit",
          type: "transfer",
          amountMinor: 20000,
          occurredOn: "2026-03-10",
          destinationAccountId: "usd",
          destinationAmountMinor: 400,
        },
      ],
      potEntries: [
        { kind: "invest", amountMinor: -20000, occurredOn: "2026-03-05" },
      ],
      homeCurrency: "EGP",
      dailyRates: [],
      todayIso: "2026-03-15",
      earliestHistoryDate: "2026-02-10",
    });

    expect(history.incomplete).toBe(false);
    expect(history.points).toEqual([
      {
        date: "2026-02-28",
        monthKey: "2026-02",
        assetsMinor: 120000,
        creditOwedMinor: 0,
        investedMinor: 0,
        netWorthMinor: 120000,
      },
      {
        date: "2026-03-15",
        monthKey: "2026-03",
        assetsMinor: 170000,
        creditOwedMinor: 10000,
        investedMinor: 20000,
        netWorthMinor: 180000,
      },
    ]);
  });
});

describe("computeGoalWhatIfProjection", () => {
  it("moves projected finish date earlier when saving extra per month", () => {
    // Remaining 60000, current growth 10000/mo -> 180 days from 2026-01-01 = 2026-06-30
    const baseline = computeGoalWhatIfProjection({
      remainingMinor: 60000,
      currentAverageMonthlyGrowthMinor: 10000,
      extraMonthlySavingMinor: 0,
      baselineProjectedFinishDate: "2026-06-30",
      targetDate: "2026-06-01",
      todayIso: "2026-01-01",
    });
    expect(baseline.projectedFinishDate).toBe("2026-06-30");
    expect(baseline.status).toBe("behind");
    expect(baseline.daysEarlier).toBe(0);

    // Extra +5000/mo -> 15000/mo -> 120 days from 2026-01-01 = 2026-05-01 (60 days earlier, now on_track)
    const boosted = computeGoalWhatIfProjection({
      remainingMinor: 60000,
      currentAverageMonthlyGrowthMinor: 10000,
      extraMonthlySavingMinor: 5000,
      baselineProjectedFinishDate: "2026-06-30",
      targetDate: "2026-06-01",
      todayIso: "2026-01-01",
    });
    expect(boosted.projectedFinishDate).toBe("2026-05-01");
    expect(boosted.status).toBe("on_track");
    expect(boosted.daysEarlier).toBe(60);
  });
});

describe("computeStreak", () => {
  it("counts consecutive ISO weeks including current week once active", () => {
    // 2026-03-18 is Wednesday of 2026-W12 (Mon 2026-03-16)
    const streak = computeStreak({
      activityDates: ["2026-03-02", "2026-03-11", "2026-03-17"],
      todayIso: "2026-03-18",
    });
    expect(streak).toEqual({
      currentWeeks: 3,
      hasActivityThisWeek: true,
      currentWeekKey: "2026-W12",
    });
  });

  it("does not break streak while current week is in progress without activity", () => {
    const streak = computeStreak({
      activityDates: ["2026-03-02", "2026-03-11"],
      todayIso: "2026-03-18",
    });
    expect(streak).toEqual({
      currentWeeks: 2,
      hasActivityThisWeek: false,
      currentWeekKey: "2026-W12",
    });
  });

  it("resets to 0 when there is a missed completed week", () => {
    const streak = computeStreak({
      activityDates: ["2026-03-02"], // W10 only; W11 missed, W12 empty
      todayIso: "2026-03-18",
    });
    expect(streak.currentWeeks).toBe(0);
    expect(streak.hasActivityThisWeek).toBe(false);
  });

  it("handles ISO week boundary across Dec/Jan", () => {
    // 2026-01-08 is Thu of 2026-W02; 2025-12-30 is Tue of 2026-W01; 2025-12-25 is Thu of 2025-W52
    const streak = computeStreak({
      activityDates: ["2025-12-25", "2025-12-30", "2026-01-08"],
      todayIso: "2026-01-08",
    });
    expect(streak.currentWeeks).toBe(3);
  });
});

describe("computeWeeklyRecap", () => {
  it("computes weekly spend, saved, goal movement days, insight, and Friday home visibility", () => {
    // 2026-03-20 is Friday of 2026-W12 (Mon 2026-03-16 .. Fri 2026-03-20)
    // Previous week: Mon 2026-03-09 .. Sun 2026-03-15
    const recap = computeWeeklyRecap({
      transactions: [
        makeTx({ id: "prev1", occurredOn: "2026-03-10", amountMinor: 5000 }),
        makeTx({ id: "cur1", occurredOn: "2026-03-17", amountMinor: 9000 }),
      ],
      potEntries: [
        { id: "p1", kind: "manual", amountMinor: 10000, occurredOn: "2026-03-18", periodId: null },
      ],
      todayIso: "2026-03-20",
      dismissedRecapWeek: null,
      goalRemainingMinor: 50000,
      averageMonthlyPotGrowthMinor: 30000, // 1000/day -> saving 10000 moved goal 10 days earlier
      untrackedCategoryId: "cat-u",
    });

    expect(recap.weekKey).toBe("2026-W12");
    expect(recap.showOnHome).toBe(true);
    expect(recap.spentThisWeekMinor).toBe(9000);
    expect(recap.spentPreviousWeekMinor).toBe(5000);
    expect(recap.spentDeltaMinor).toBe(4000);
    expect(recap.savedThisWeekMinor).toBe(10000);
    expect(recap.goalMovementDays).toBe(10);
    expect(recap.insight).toEqual({
      kind: "category_increase",
      categoryName: "Food",
      deltaMinor: 4000,
    });

    // Dismissing hides from Home
    const dismissed = computeWeeklyRecap({
      transactions: [],
      potEntries: [],
      todayIso: "2026-03-20",
      dismissedRecapWeek: "2026-W12",
      goalRemainingMinor: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: null,
    });
    expect(dismissed.showOnHome).toBe(false);

    // Thursday is hidden from Home
    const thursday = computeWeeklyRecap({
      transactions: [],
      potEntries: [],
      todayIso: "2026-03-19",
      dismissedRecapWeek: null,
      goalRemainingMinor: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: null,
    });
    expect(thursday.showOnHome).toBe(false);
  });

  it("prioritizes high untracked share insight at >= 25%", () => {
    const recap = computeWeeklyRecap({
      transactions: [
        makeTx({ id: "c1", occurredOn: "2026-03-17", amountMinor: 6000 }),
        makeTx({
          id: "c2",
          occurredOn: "2026-03-18",
          type: "adjustment",
          amountMinor: -4000,
          amountHomeMinor: -4000,
          categoryId: "cat-u",
          categoryName: "Untracked",
          categoryIsSystem: true,
        }),
      ],
      potEntries: [],
      todayIso: "2026-03-20",
      dismissedRecapWeek: null,
      goalRemainingMinor: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: "cat-u",
    });

    expect(recap.insight).toEqual({
      kind: "untracked_high",
      untrackedPercent: 40,
    });
  });
});

describe("selectPendingMilestone", () => {
  it("selects highest uncelebrated goal and streak milestones", () => {
    expect(
      selectPendingMilestone({
        value: 24,
        thresholds: GOAL_MILESTONES,
        lastCelebrated: 0,
      }),
    ).toBeNull();
    expect(
      selectPendingMilestone({
        value: 60,
        thresholds: GOAL_MILESTONES,
        lastCelebrated: 0,
      }),
    ).toBe(50);
    expect(
      selectPendingMilestone({
        value: 60,
        thresholds: GOAL_MILESTONES,
        lastCelebrated: 50,
      }),
    ).toBeNull();
    expect(
      selectPendingMilestone({
        value: 12,
        thresholds: STREAK_MILESTONES,
        lastCelebrated: 4,
      }),
    ).toBe(12);
  });
});
