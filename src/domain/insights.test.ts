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
  selectPendingGoalMilestone,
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

  it("nets positive corrections against Untracked floored at zero and includes previous-only categories (N7)", () => {
    const periods = [
      { id: "p1", startDate: "2026-01-01" },
      { id: "p2", startDate: "2026-02-01" },
    ];
    const result = computeCategorySpending({
      transactions: [
        // Period 1: Dining 4000 (not spent in period 2)
        makeTx({
          id: "t-prev",
          occurredOn: "2026-01-10",
          amountMinor: 4000,
          categoryId: "cat-dining",
          categoryName: "Dining",
        }),
        // Period 2: Food 5000, Untracked expense 1000, positive adjustment +3000 on debit (-3000 spend) -> nets to -2000 -> floored at 0
        makeTx({ id: "t-food", occurredOn: "2026-02-05", amountMinor: 5000 }),
        makeTx({
          id: "t-u1",
          occurredOn: "2026-02-06",
          amountMinor: 1000,
          categoryId: "cat-u",
          categoryName: "Untracked",
          categoryIsSystem: true,
        }),
        makeTx({
          id: "t-adj",
          occurredOn: "2026-02-07",
          type: "adjustment",
          amountMinor: 3000,
          amountHomeMinor: 3000,
          categoryId: "cat-u",
          categoryName: "Untracked",
          categoryIsSystem: true,
        }),
      ],
      periods,
      todayIso: "2026-02-15",
      earliestHistoryDate: "2026-01-10",
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });

    expect(result.totalSpentMinor).toBe(5000);
    // Dining (previous-only) must appear with currentMinor 0, prev avg 4000, delta -4000 (-100%)
    const dining = result.rows.find((r) => r.categoryId === "cat-dining");
    expect(dining).toMatchObject({
      currentMinor: 0,
      sharePercent: 0,
      previousAverageMinor: 4000,
      deltaMinor: -4000,
      deltaPercent: -100,
    });
    // Untracked floored at 0 and not in previous -> omitted
    expect(result.rows.find((r) => r.isUntracked)).toBeUndefined();
  });
});

describe("computeSavingsRateByPeriod", () => {
  it("attributes sweep to previous period, floor to new period, excludes invest, and marks current in progress (N1)", () => {
    // N1 exact case: two periods, income 10000 each, floor 2000 each, sweep 15400 at second payday -> 174% then 20%
    const periods = [
      { id: "p1", startDate: "2026-01-01" },
      { id: "p2", startDate: "2026-02-01" },
    ];
    const transactions: InsightsTransactionInput[] = [
      makeTx({
        id: "inc1",
        type: "income",
        occurredOn: "2026-01-01",
        amountMinor: 10000,
        categoryId: "cat-sal",
        categoryName: "Salary",
      }),
      makeTx({
        id: "inc2",
        type: "income",
        occurredOn: "2026-02-01",
        amountMinor: 10000,
        categoryId: "cat-sal",
        categoryName: "Salary",
      }),
    ];
    const potEntries = [
      { id: "pe1", kind: "floor" as const, amountMinor: 2000, occurredOn: "2026-01-01", periodId: "p1" },
      // Invest must NOT change saved!
      { id: "pe-inv", kind: "invest" as const, amountMinor: -1000, occurredOn: "2026-01-15", periodId: null },
      { id: "pe2", kind: "sweep" as const, amountMinor: 15400, occurredOn: "2026-02-01", periodId: "p2" },
      { id: "pe3", kind: "floor" as const, amountMinor: 2000, occurredOn: "2026-02-01", periodId: "p2" },
    ];

    const rows = computeSavingsRateByPeriod({
      periods,
      transactions,
      potEntries,
      todayIso: "2026-02-20",
      homeCurrency: "EGP",
    });

    expect(rows).toEqual([
      {
        periodId: "p1",
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        isCurrent: false,
        incomeMinor: 10000,
        spendingMinor: 0,
        savedMinor: 17400, // 2000 floor + 15400 sweep at next payday
        savingsRatePercent: 174,
        incomplete: false,
        missingRatePairs: [],
      },
      {
        periodId: "p2",
        startDate: "2026-02-01",
        endDate: "2026-02-20",
        isCurrent: true,
        incomeMinor: 10000,
        spendingMinor: 0,
        savedMinor: 2000, // floor only so far
        savingsRatePercent: 20,
        incomplete: false,
        missingRatePairs: [],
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

  it("excludes accounts before their creation date (N6 mid-history account)", () => {
    // N6 exact case:
    // Opening bank 20000 (created Jan 1), expense 1000 in Jan -> bank balance = 19000
    // Archived cash 700 (created Jan 1)
    // USD wallet opened in February (created Feb 5) with opening balance 100 USD at rate 50 (= 5000 EGP)
    // January month-end MUST be 19700 (19000 + 700), February = 24700 (19000 + 700 + 5000).
    const history = computeNetWorthHistory({
      accounts: [
        {
          id: "bank",
          type: "debit",
          currency: "EGP",
          balanceMinor: 19000,
          customRateToHome: null,
          createdOn: "2026-01-01",
        },
        {
          id: "cash-arch",
          type: "cash",
          currency: "EGP",
          balanceMinor: 700,
          customRateToHome: null,
          createdOn: "2026-01-01",
        },
        {
          id: "usd-wallet",
          type: "wallet",
          currency: "USD",
          balanceMinor: 100,
          customRateToHome: "50",
          createdOn: "2026-02-05",
        },
      ],
      transactions: [
        {
          accountId: "bank",
          type: "expense",
          amountMinor: 1000,
          occurredOn: "2026-01-15",
          destinationAccountId: null,
          destinationAmountMinor: null,
        },
      ],
      potEntries: [],
      homeCurrency: "EGP",
      dailyRates: [{ base: "USD", quote: "EGP", rate: "50" }],
      todayIso: "2026-02-20",
      earliestHistoryDate: "2026-01-01",
    });

    expect(history.incomplete).toBe(false);
    expect(history.points).toEqual([
      {
        date: "2026-01-31",
        monthKey: "2026-01",
        assetsMinor: 19700,
        creditOwedMinor: 0,
        investedMinor: 0,
        netWorthMinor: 19700,
      },
      {
        date: "2026-02-20",
        monthKey: "2026-02",
        assetsMinor: 24700,
        creditOwedMinor: 0,
        investedMinor: 0,
        netWorthMinor: 24700,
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

  it("compares same weekdays of previous week, handles income/savings-only weeks, and computes true unclamped goal movement (N9)", () => {
    // 2026-03-18 is Wednesday of W12 (Mon 2026-03-16 .. Wed 2026-03-18).
    // Previous week same weekdays: Mon 2026-03-09 .. Wed 2026-03-11 (Thu 2026-03-12 must be excluded!).
    const recap = computeWeeklyRecap({
      transactions: [
        makeTx({ id: "prev-tue", occurredOn: "2026-03-10", amountMinor: 2000 }),
        makeTx({ id: "prev-thu", occurredOn: "2026-03-12", amountMinor: 9000 }),
        // Income-only this week
        makeTx({
          id: "inc-this",
          type: "income",
          occurredOn: "2026-03-17",
          amountMinor: 50000,
          categoryId: "cat-sal",
          categoryName: "Salary",
        }),
      ],
      potEntries: [
        // N9 goal movement case: target 1000, progress before = 990, deposit 300 -> progress now = 1290
        { id: "p-dep", kind: "manual", amountMinor: 300, occurredOn: "2026-03-17", periodId: null },
      ],
      todayIso: "2026-03-18",
      dismissedRecapWeek: null,
      goalTargetMinor: 1000,
      goalProgressMinor: 1290,
      averageMonthlyPotGrowthMinor: 300,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });

    expect(recap.previousWeekStart).toBe("2026-03-09");
    expect(recap.previousWeekEnd).toBe("2026-03-11");
    expect(recap.spentPreviousWeekMinor).toBe(2000); // Thu 9000 excluded!
    expect(recap.spentThisWeekMinor).toBe(0);
    expect(recap.insight).toEqual({ kind: "no_spending" });
    // True remaining before = 1000 - 990 = 10 -> ceil(10*30/300) = 1 day; now = 0 -> movement = 1 day (not 30!)
    expect(recap.goalMovementDays).toBe(1);
  });

  it("marks recap incomplete and withholds delta and insight when a rate is missing (N2)", () => {
    const recap = computeWeeklyRecap({
      transactions: [
        makeTx({
          id: "usd-missing",
          occurredOn: "2026-03-17",
          currency: "USD",
          amountMinor: 5000,
          amountHomeMinor: null,
        }),
      ],
      potEntries: [],
      todayIso: "2026-03-20",
      dismissedRecapWeek: null,
      goalRemainingMinor: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });

    expect(recap.incomplete).toBe(true);
    expect(recap.missingRatePairs).toEqual(["USD->EGP"]);
    expect(recap.spentDeltaMinor).toBeNull();
    expect(recap.insight).toBeNull();
  });

  it("handles prior-week purchases outside same weekdays (Dec 11-13 vs week of Dec 14-17) and young accounts", () => {
    // Repro fixture: today is Thu 2026-12-17. Week of Dec 14 (Mon..Thu).
    // Same weekdays last week are Mon Dec 7 .. Thu Dec 10.
    // Purchases on Fri Dec 11, Sat Dec 12, Sun Dec 13 (including USD and credit card), salary on Dec 17.
    const txs: InsightsTransactionInput[] = [
      makeTx({ id: "t1", occurredOn: "2026-12-11", amountMinor: 3_500, categoryId: "cat-tr", categoryName: "Transport" }),
      makeTx({ id: "t2", occurredOn: "2026-12-11", amountMinor: 18_000, categoryId: "cat-gr", categoryName: "Groceries" }),
      makeTx({ id: "t3", occurredOn: "2026-12-12", amountMinor: 21_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
      makeTx({ id: "t4", occurredOn: "2026-12-12", amountMinor: 7_500, categoryId: "cat-cf", categoryName: "Coffee & Snacks" }),
      makeTx({ id: "t5", accountType: "credit", occurredOn: "2026-12-13", amountMinor: 64_000, categoryId: "cat-sh", categoryName: "Shopping" }),
      makeTx({ id: "t6", currency: "USD", occurredOn: "2026-12-13", amountMinor: 800, amountHomeMinor: 43_352, categoryId: "cat-sh", categoryName: "Shopping" }),
      makeTx({ id: "t7", occurredOn: "2026-12-15", amountMinor: 28_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
      makeTx({ id: "sal", type: "income", occurredOn: "2026-12-17", amountMinor: 2_475_000, categoryId: "cat-sal", categoryName: "Salary" }),
    ];

    const recap = computeWeeklyRecap({
      transactions: txs,
      potEntries: [],
      todayIso: "2026-12-17",
      dismissedRecapWeek: null,
      averageMonthlyPotGrowthMinor: 400_000,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
      accountCreatedOn: "2026-12-11",
    });

    expect(recap.weekStart).toBe("2026-12-14");
    expect(recap.weekEnd).toBe("2026-12-17");
    expect(recap.previousWeekStart).toBe("2026-12-07");
    expect(recap.previousWeekEnd).toBe("2026-12-10");
    expect(recap.spentPreviousWeekMinor).toBe(0);
    expect(recap.previousWeekComparison).toBe("no_same_days_spend");
    expect(recap.spentDeltaMinor).toBeNull();

    // When today is Sun 2026-12-20, the same weekdays cover full previous week (Dec 7..Dec 13)
    // and include credit card + USD purchases (= 1,573.52 EGP).
    const fullWeekRecap = computeWeeklyRecap({
      transactions: txs,
      potEntries: [],
      todayIso: "2026-12-20",
      dismissedRecapWeek: null,
      averageMonthlyPotGrowthMinor: 400_000,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
      accountCreatedOn: "2026-12-11",
    });
    expect(fullWeekRecap.previousWeekComparison).toBe("comparable");
    expect(fullWeekRecap.spentPreviousWeekMinor).toBe(157_352);

    // When the sign-in account is younger than the previous week (created Dec 15),
    // even a backdated transaction in last week does not create a comparison.
    const youngAccountRecap = computeWeeklyRecap({
      transactions: [
        makeTx({ id: "t-backdated", occurredOn: "2026-12-08", amountMinor: 50_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
        makeTx({ id: "t7", occurredOn: "2026-12-15", amountMinor: 28_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
      ],
      potEntries: [],
      todayIso: "2026-12-17",
      dismissedRecapWeek: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
      accountCreatedOn: "2026-12-15",
    });
    expect(youngAccountRecap.previousWeekComparison).toBe("none");
    expect(youngAccountRecap.spentDeltaMinor).toBeNull();
  });

  it("marks weekly recap comparison unavailable when a missing rate affects last week's same days while keeping this week's total", () => {
    const recap = computeWeeklyRecap({
      transactions: [
        // Last week same-days (Mon Dec 7..Thu Dec 10): foreign tx with missing rate
        makeTx({
          id: "t-prev-missing",
          occurredOn: "2026-12-08",
          amountMinor: 10_000,
          currency: "EUR",
          amountHomeMinor: null,
          categoryId: "cat-fd",
          categoryName: "Food & Dining",
        }),
        // This week (Mon Dec 14..Thu Dec 17): complete home-currency spend
        makeTx({
          id: "t-this-complete",
          occurredOn: "2026-12-15",
          amountMinor: 35_000,
          currency: "EGP",
          amountHomeMinor: 35_000,
          categoryId: "cat-fd",
          categoryName: "Food & Dining",
        }),
      ],
      potEntries: [],
      todayIso: "2026-12-17",
      dismissedRecapWeek: null,
      averageMonthlyPotGrowthMinor: 0,
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
      accountCreatedOn: "2026-12-01",
    });

    expect(recap.spentThisWeekMinor).toBe(35_000);
    expect(recap.previousWeekComparison).toBe("unavailable");
    expect(recap.spentDeltaMinor).toBeNull();
    expect(recap.missingRatePairs).toEqual(["EUR->EGP"]);
  });
});

describe("computeCategorySpending young-period fallback (E5)", () => {
  it("falls back to last 30 days when current period is younger than 7 days", () => {
    const result = computeCategorySpending({
      transactions: [
        makeTx({ id: "t-prev", occurredOn: "2026-12-11", amountMinor: 18_000, categoryId: "cat-gr", categoryName: "Groceries" }),
        makeTx({ id: "t-today", occurredOn: "2026-12-17", amountMinor: 5_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
      ],
      periods: [{ id: "p1", startDate: "2026-12-17" }],
      todayIso: "2026-12-17",
      earliestHistoryDate: "2026-12-11",
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });

    expect(result.window.isFallback30Days).toBe(true);
    expect(result.window.from).toBe("2026-11-18");
    expect(result.window.to).toBe("2026-12-17");
    expect(result.totalSpentMinor).toBe(23_000);
    expect(result.previousPeriodCount).toBe(0);
    for (const row of result.rows) {
      expect(row.previousAverageMinor).toBeNull();
      expect(row.deltaMinor).toBeNull();
      expect(row.deltaPercent).toBeNull();
    }

    // Even when older transactions exist (>30 days ago) and no period exists yet,
    // the 30-day fallback withholds all previous-window comparisons and deltas.
    const noPeriodsFallback = computeCategorySpending({
      transactions: [
        makeTx({ id: "t-very-old", occurredOn: "2026-10-25", amountMinor: 40_000, categoryId: "cat-gr", categoryName: "Groceries" }),
        makeTx({ id: "t-recent", occurredOn: "2026-12-15", amountMinor: 12_000, categoryId: "cat-gr", categoryName: "Groceries" }),
      ],
      periods: [],
      todayIso: "2026-12-17",
      earliestHistoryDate: "2026-10-25",
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });
    expect(noPeriodsFallback.window.isFallback30Days).toBe(true);
    expect(noPeriodsFallback.previousPeriodCount).toBe(0);
    expect(noPeriodsFallback.rows).toHaveLength(1);
    expect(noPeriodsFallback.rows[0]?.previousAverageMinor).toBeNull();
    expect(noPeriodsFallback.rows[0]?.deltaMinor).toBeNull();
    expect(noPeriodsFallback.rows[0]?.deltaPercent).toBeNull();

    // Once period is 7 days old (Dec 11..Dec 17 = 7 days), use the period window.
    const matureResult = computeCategorySpending({
      transactions: [
        makeTx({ id: "t-old", occurredOn: "2026-12-05", amountMinor: 10_000, categoryId: "cat-gr", categoryName: "Groceries" }),
        makeTx({ id: "t-in", occurredOn: "2026-12-12", amountMinor: 5_000, categoryId: "cat-fd", categoryName: "Food & Dining" }),
      ],
      periods: [{ id: "p1", startDate: "2026-12-11" }],
      todayIso: "2026-12-17",
      earliestHistoryDate: "2026-12-05",
      untrackedCategoryId: "cat-u",
      homeCurrency: "EGP",
    });

    expect(matureResult.window.isFallback30Days).toBe(false);
    expect(matureResult.window.from).toBe("2026-12-11");
    expect(matureResult.totalSpentMinor).toBe(5_000);
  });
});

describe("selectPendingMilestone & selectPendingGoalMilestone (N10)", () => {
  it("compares exact goal progress without rounding (9950 of 10000 is not 100%) and picks highest crossed", () => {
    expect(
      selectPendingGoalMilestone({
        progressMinor: 9950,
        targetAmountMinor: 10000,
        lastCelebrated: 75,
      }),
    ).toBeNull();
    expect(
      selectPendingGoalMilestone({
        progressMinor: 9950,
        targetAmountMinor: 10000,
        lastCelebrated: 0,
      }),
    ).toBe(75);
    expect(
      selectPendingGoalMilestone({
        progressMinor: 10000,
        targetAmountMinor: 10000,
        lastCelebrated: 75,
      }),
    ).toBe(100);
  });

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
