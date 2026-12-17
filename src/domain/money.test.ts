import { describe, expect, it } from "vitest";
import {
  currencyCodeSchema,
  exceedsMaxAmount,
  formatMoney,
  getCurrencyFractionDigits,
  isSupportedCurrency,
  parseDecimalToMinorUnits,
} from "./money";

describe("money domain utilities", () => {
  it("formats integer minor units with ISO currency code", () => {
    expect(formatMoney(125050, "EGP", "en")).toContain("1,250.50");
    expect(formatMoney(0, "USD", "en")).toBe("$0.00");
    expect(formatMoney(-500, "USD", "en")).toBe("-$5.00");
    expect(formatMoney(5, "USD", "en")).toBe("$0.05");
  });

  it("formats MAX_SAFE_INTEGER minor units without floating-point precision loss", () => {
    expect(formatMoney(9007199254740991, "USD", "en")).toMatch(/409\.91$/);
    expect(formatMoney(-9007199254740991, "USD", "en")).toMatch(/409\.91$/);
  });

  it("handles zero-decimal currencies", () => {
    expect(getCurrencyFractionDigits("JPY", "en")).toBe(0);
    expect(formatMoney(1500, "JPY", "en")).toContain("1,500");
  });

  it("rejects non-integer minor units", () => {
    expect(() => formatMoney(12.34, "EGP", "en")).toThrow(RangeError);
  });

  it("validates ISO 4217 currencies via Intl.supportedValuesOf", () => {
    expect(isSupportedCurrency("EGP")).toBe(true);
    expect(isSupportedCurrency("USD")).toBe(true);
    expect(isSupportedCurrency("EUR")).toBe(true);
    expect(isSupportedCurrency("ZZZ")).toBe(false);
    expect(isSupportedCurrency("usd")).toBe(false);
    expect(currencyCodeSchema.safeParse("egp").success).toBe(true);
    expect(currencyCodeSchema.safeParse("ZZZ").success).toBe(false);
  });

  it("parses decimal strings into minor units without float error", () => {
    expect(parseDecimalToMinorUnits("19.99", "USD")).toBe(1999);
    expect(parseDecimalToMinorUnits("0.1", "EGP")).toBe(10);
    expect(parseDecimalToMinorUnits("1500", "JPY")).toBe(1500);
    expect(parseDecimalToMinorUnits("12.345", "USD")).toBeNull();
    expect(parseDecimalToMinorUnits("abc", "USD")).toBeNull();
  });

  it("detects when a decimal input exceeds MAX_AMOUNT_MINOR across exponents 0, 2, and 3", () => {
    // Exponent 0 (JPY): MAX_AMOUNT_MINOR = 10,000,000,000,000 JPY
    expect(getCurrencyFractionDigits("JPY", "en")).toBe(0);
    expect(exceedsMaxAmount("100000000001", "JPY")).toBe(false);
    expect(exceedsMaxAmount("10000000000000", "JPY")).toBe(false);
    expect(exceedsMaxAmount("10000000000001", "JPY")).toBe(true);

    // Exponent 2 (EGP / USD): MAX_AMOUNT_MINOR = 100,000,000,000.00
    expect(getCurrencyFractionDigits("EGP", "en")).toBe(2);
    expect(exceedsMaxAmount("100000000000", "EGP")).toBe(false);
    expect(exceedsMaxAmount("100000000000.00", "EGP")).toBe(false);
    expect(exceedsMaxAmount("100000000000.01", "EGP")).toBe(true);
    expect(exceedsMaxAmount("999999999999", "EGP")).toBe(true);
    expect(exceedsMaxAmount("99999999999999999999", "EGP")).toBe(true);
    expect(exceedsMaxAmount("", "EGP")).toBe(false);
    expect(exceedsMaxAmount("123.", "EGP")).toBe(false);

    // Exponent 3 (KWD): MAX_AMOUNT_MINOR = 10,000,000,000.000 KWD
    expect(getCurrencyFractionDigits("KWD", "en")).toBe(3);
    expect(exceedsMaxAmount("10000000000", "KWD")).toBe(false);
    expect(exceedsMaxAmount("10000000000.000", "KWD")).toBe(false);
    expect(exceedsMaxAmount("10000000000.001", "KWD")).toBe(true);
    expect(exceedsMaxAmount("10000000001", "KWD")).toBe(true);
  });
});
