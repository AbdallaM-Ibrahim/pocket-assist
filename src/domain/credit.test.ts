import { describe, expect, it } from "vitest";
import {
  computePerPurchaseCreditSummary,
  computeStatementCreditSummary,
  computeStatementDueDate,
  deriveCreditLimitMinor,
  type CreditAccountInput,
  type CreditTransactionInput,
} from "./credit";

function makeCreditAccount(
  overrides: Partial<CreditAccountInput> = {},
): CreditAccountInput {
  return {
    id: "cc-1",
    openingBalanceMinor: 0,
    createdOn: "2026-01-01",
    creditBillingMode: "statement",
    creditLimitMinor: 1000000,
    creditDueDay: 25,
    creditDueAfterDays: 30,
    certificateAmountMinor: null,
    certificatePercentage: null,
    ...overrides,
  };
}

describe("credit domain utilities", () => {
  it("derives credit limit from certificate amount and percentage", () => {
    expect(
      deriveCreditLimitMinor({
        creditLimitMinor: 500000,
        certificateAmountMinor: 10000000,
        certificatePercentage: "80",
      }),
    ).toBe(8000000);

    // 1000000 * 85.55% = 855500
    expect(
      deriveCreditLimitMinor({
        creditLimitMinor: null,
        certificateAmountMinor: 1000000,
        certificatePercentage: "85.55",
      }),
    ).toBe(855500);

    // Falls back to explicit creditLimitMinor when certificate not fully set
    expect(
      deriveCreditLimitMinor({
        creditLimitMinor: 500000,
        certificateAmountMinor: 10000000,
        certificatePercentage: null,
      }),
    ).toBe(500000);
  });

  it("clamps statement due days 29-31 in short months and leap years", () => {
    expect(computeStatementDueDate("2025-01", 31)).toBe("2025-02-28");
    expect(computeStatementDueDate("2024-01", 31)).toBe("2024-02-29");
    expect(computeStatementDueDate("2025-01", 29)).toBe("2025-02-28");
    expect(computeStatementDueDate("2025-03", 31)).toBe("2025-04-30");
    expect(computeStatementDueDate("2025-12", 25)).toBe("2026-01-25");
  });

  it("returns oldest unpaid statement amount + total unpaid statements + overdue flag across two unpaid statements", () => {
    const account = makeCreditAccount({ creditDueDay: 25 });
    const txs: CreditTransactionInput[] = [
      // Jan purchase: 1000.00 (due 2026-02-25)
      {
        id: "t1",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 100000,
        destinationAmountMinor: null,
        occurredOn: "2026-01-15",
        occurredAt: "2026-01-15T10:00:00Z",
      },
      // Feb purchase: 2000.00 (due 2026-03-25)
      {
        id: "t2",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 200000,
        destinationAmountMinor: null,
        occurredOn: "2026-02-10",
        occurredAt: "2026-02-10T10:00:00Z",
      },
      // Mar purchase (current month): 500.00
      {
        id: "t3",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 50000,
        destinationAmountMinor: null,
        occurredOn: "2026-03-05",
        occurredAt: "2026-03-05T10:00:00Z",
      },
    ];

    // On 2026-03-10: Jan (1000.00 due 2026-02-25, OVERDUE) and Feb (2000.00 due 2026-03-25)
    const unpaid = computeStatementCreditSummary(account, txs, "2026-03-10");
    expect(unpaid.statementDueMinor).toBe(100000);
    expect(unpaid.statementDueDate).toBe("2026-02-25");
    expect(unpaid.totalUnpaidStatementsMinor).toBe(300000);
    expect(unpaid.hasOverdueStatement).toBe(true);
    expect(unpaid.currentCycleUnsettledMinor).toBe(50000);
    expect(unpaid.totalOwedMinor).toBe(350000);
    expect(unpaid.remainingLimitMinor).toBe(650000);

    // Partial payment of 1200.00 settles all of Jan (1000.00) and 200.00 of Feb
    const partial = computeStatementCreditSummary(
      account,
      [
        ...txs,
        {
          id: "p1",
          accountId: "debit-1",
          destinationAccountId: "cc-1",
          type: "transfer",
          amountMinor: 120000,
          destinationAmountMinor: 120000,
          occurredOn: "2026-02-20",
          occurredAt: "2026-02-20T10:00:00Z",
        },
      ],
      "2026-03-10",
    );
    expect(partial.statementDueMinor).toBe(180000);
    expect(partial.statementDueDate).toBe("2026-03-25");
    expect(partial.totalUnpaidStatementsMinor).toBe(180000);
    expect(partial.hasOverdueStatement).toBe(false);
    expect(partial.currentCycleUnsettledMinor).toBe(50000);
    expect(partial.totalOwedMinor).toBe(230000);

    // Overpayment of 4000.00 settles everything + leaves -500.00 credit balance
    const overpaid = computeStatementCreditSummary(
      account,
      [
        ...txs,
        {
          id: "p2",
          accountId: "debit-1",
          destinationAccountId: "cc-1",
          type: "transfer",
          amountMinor: 400000,
          destinationAmountMinor: 400000,
          occurredOn: "2026-03-08",
          occurredAt: "2026-03-08T10:00:00Z",
        },
      ],
      "2026-03-10",
    );
    expect(overpaid.statementDueMinor).toBe(0);
    expect(overpaid.statementDueDate).toBeNull();
    expect(overpaid.totalUnpaidStatementsMinor).toBe(0);
    expect(overpaid.hasOverdueStatement).toBe(false);
    expect(overpaid.currentCycleUnsettledMinor).toBe(0);
    expect(overpaid.totalOwedMinor).toBe(-50000);
    expect(overpaid.remainingLimitMinor).toBe(1050000);
  });

  it("anchors opening debt to the account creation month and never moves it forward after month rollover", () => {
    const account = makeCreditAccount({
      openingBalanceMinor: 150000,
      createdOn: "2026-01-12",
      creditDueDay: 25,
    });

    // Same month as creation (Jan): sits in current cycle
    const inJan = computeStatementCreditSummary(account, [], "2026-01-20");
    expect(inJan.statementDueMinor).toBe(0);
    expect(inJan.statementDueDate).toBeNull();
    expect(inJan.currentCycleUnsettledMinor).toBe(150000);

    // After rollover into Feb: due on 2026-02-25, not yet overdue on Feb 10
    const inFeb = computeStatementCreditSummary(account, [], "2026-02-10");
    expect(inFeb.statementDueMinor).toBe(150000);
    expect(inFeb.statementDueDate).toBe("2026-02-25");
    expect(inFeb.totalUnpaidStatementsMinor).toBe(150000);
    expect(inFeb.hasOverdueStatement).toBe(false);

    // After another rollover into Mar: STILL anchored to 2026-02-25 and now overdue!
    const inMar = computeStatementCreditSummary(account, [], "2026-03-10");
    expect(inMar.statementDueMinor).toBe(150000);
    expect(inMar.statementDueDate).toBe("2026-02-25");
    expect(inMar.totalUnpaidStatementsMinor).toBe(150000);
    expect(inMar.hasOverdueStatement).toBe(true);
  });

  it("calculates per-purchase mode settling oldest purchase first", () => {
    const account = makeCreditAccount({
      creditBillingMode: "per_purchase",
      creditDueAfterDays: 30,
      creditLimitMinor: 500000,
    });
    const txs: CreditTransactionInput[] = [
      {
        id: "p1",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 10000,
        destinationAmountMinor: null,
        occurredOn: "2026-03-01",
        occurredAt: "2026-03-01T10:00:00Z",
      },
      {
        id: "p2",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 25000,
        destinationAmountMinor: null,
        occurredOn: "2026-03-05",
        occurredAt: "2026-03-05T10:00:00Z",
      },
      {
        id: "p3",
        accountId: "cc-1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 15000,
        destinationAmountMinor: null,
        occurredOn: "2026-03-05",
        occurredAt: "2026-03-05T18:00:00Z",
      },
      // Payment of 150.00 settles p1 (100.00) and 50.00 of p2
      {
        id: "pay1",
        accountId: "debit-1",
        destinationAccountId: "cc-1",
        type: "transfer",
        amountMinor: 15000,
        destinationAmountMinor: 15000,
        occurredOn: "2026-03-10",
        occurredAt: "2026-03-10T10:00:00Z",
      },
    ];

    const summary = computePerPurchaseCreditSummary(account, txs, "2026-03-15");
    expect(summary.totalOwedMinor).toBe(35000);
    expect(summary.remainingLimitMinor).toBe(465000);
    expect(summary.openPurchases).toHaveLength(2);
    expect(summary.openPurchases[0]).toEqual({
      transactionId: "p2",
      occurredDate: "2026-03-05",
      dueDate: "2026-04-04",
      originalAmountMinor: 25000,
      remainingAmountMinor: 20000,
    });
    expect(summary.openPurchases[1]).toEqual({
      transactionId: "p3",
      occurredDate: "2026-03-05",
      dueDate: "2026-04-04",
      originalAmountMinor: 15000,
      remainingAmountMinor: 15000,
    });
    expect(summary.nextDueDate).toBe("2026-04-04");
    expect(summary.nextDueAmountMinor).toBe(35000);
  });
});
