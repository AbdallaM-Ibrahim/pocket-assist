import { describe, expect, it } from "vitest";
import {
  computeAccountBalanceMinor,
  defaultIncludeInSpendable,
  sumExactMinor,
  type BalanceTransactionInput,
} from "./accounts";

describe("account balance domain utilities", () => {
  it("computes default includeInSpendable correctly", () => {
    expect(defaultIncludeInSpendable("cash", "EGP", "EGP")).toBe(true);
    expect(defaultIncludeInSpendable("debit", "EGP", "EGP")).toBe(true);
    expect(defaultIncludeInSpendable("cash", "USD", "EGP")).toBe(false);
    expect(defaultIncludeInSpendable("credit", "EGP", "EGP")).toBe(false);
    expect(defaultIncludeInSpendable("wallet", "EGP", "EGP")).toBe(false);
  });

  it("computes balance for cash/debit accounts across all transaction types", () => {
    const txs: BalanceTransactionInput[] = [
      {
        accountId: "a1",
        destinationAccountId: null,
        type: "income",
        amountMinor: 50000,
        destinationAmountMinor: null,
      },
      {
        accountId: "a1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 12000,
        destinationAmountMinor: null,
      },
      {
        accountId: "a1",
        destinationAccountId: "a2",
        type: "transfer",
        amountMinor: 10000,
        destinationAmountMinor: 200,
      },
      {
        accountId: "a2",
        destinationAccountId: "a1",
        type: "transfer",
        amountMinor: 100,
        destinationAmountMinor: 5000,
      },
      {
        accountId: "a1",
        destinationAccountId: null,
        type: "adjustment",
        amountMinor: -1000,
        destinationAmountMinor: null,
      },
    ];

    // 100000 + 50000 - 12000 - 10000 + 5000 - 1000 = 132000
    expect(
      computeAccountBalanceMinor(
        { id: "a1", type: "debit", openingBalanceMinor: 100000 },
        txs,
      ),
    ).toBe(132000);
  });

  it("computes owed balance for credit accounts", () => {
    const txs: BalanceTransactionInput[] = [
      {
        accountId: "cc1",
        destinationAccountId: null,
        type: "expense",
        amountMinor: 25000,
        destinationAmountMinor: null,
      },
      {
        accountId: "debit1",
        destinationAccountId: "cc1",
        type: "transfer",
        amountMinor: 15000,
        destinationAmountMinor: 15000,
      },
      {
        accountId: "cc1",
        destinationAccountId: null,
        type: "income",
        amountMinor: 2000,
        destinationAmountMinor: null,
      },
    ];

    // opening 5000 + expense 25000 - payment 15000 - refund 2000 = 13000 owed
    expect(
      computeAccountBalanceMinor(
        { id: "cc1", type: "credit", openingBalanceMinor: 5000 },
        txs,
      ),
    ).toBe(13000);
  });

  it("uses exact BigInt arithmetic and throws on safe-integer overflow", () => {
    expect(sumExactMinor([5_000_000_000_000, 5_000_000_000_000])).toBe(
      10_000_000_000_000,
    );
    expect(() =>
      sumExactMinor([Number.MAX_SAFE_INTEGER, 1]),
    ).toThrow(RangeError);
  });
});
