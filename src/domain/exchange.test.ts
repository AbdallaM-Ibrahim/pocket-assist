import { describe, expect, it } from "vitest";
import {
  computeImpliedRate,
  computePairedCounterAmountMinor,
  convertMinorUnits,
  convertMinorUnitsRational,
  customRateDecimalStringSchema,
  invertDecimalRate,
  isValidPositiveDecimal,
  MAX_RATE_VALUE,
  percentageDecimalStringSchema,
  positiveDecimalStringSchema,
  resolveCurrencyPairRate,
  resolveEffectiveRate,
} from "./exchange";

describe("exchange domain utilities", () => {
  it("converts between currencies without binary float drift", () => {
    // 100.00 USD at 50.25 EGP/USD = 5025.00 EGP
    expect(convertMinorUnits(10000, "USD", "EGP", "50.25")).toBe(502500);
    // Classic binary float trap: 19.99 * 1.1 = 21.989 -> rounds to 21.99 (2199)
    expect(convertMinorUnits(1999, "USD", "EUR", "1.1")).toBe(2199);
    // 0.1 + 0.2 style trap: 100 minor * 0.145 = 14.5 -> half-away-from-zero = 15
    expect(convertMinorUnits(100, "USD", "EUR", "0.145")).toBe(15);
    expect(convertMinorUnits(-100, "USD", "EUR", "0.145")).toBe(-15);
    expect(convertMinorUnits(0, "USD", "EGP", "50.25")).toBe(0);
  });

  it("handles currencies with different fraction digits (USD <-> JPY)", () => {
    // 10.00 USD (1000 cents) * 150.25 JPY/USD = 1502.5 JPY -> rounds to 1503 JPY
    expect(convertMinorUnits(1000, "USD", "JPY", "150.25")).toBe(1503);
    // 1500 JPY * 0.00667 USD/JPY = 10.005 USD -> 1001 cents
    expect(convertMinorUnits(1500, "JPY", "USD", "0.00667")).toBe(1001);
  });

  it("computes implied exchange rates exactly and never returns zero", () => {
    expect(computeImpliedRate(10000, "USD", 502500, "EGP")).toBe("50.25");
    expect(computeImpliedRate(10000, "USD", 10000, "USD")).toBe("1");
    expect(computeImpliedRate(1000, "USD", 1500, "JPY")).toBe("150");
    // Tiny ratio: 10,000,000 -> 1 must not round to "0"
    const tiny = computeImpliedRate(10000000, "EGP", 1, "USD");
    expect(tiny).not.toBe("0");
    expect(tiny).toBe("0.0000001");
    expect(invertDecimalRate("50")).toBe("0.02");
  });

  it("enforces linear-time decimal length, scale, and upper-bound caps", () => {
    expect(isValidPositiveDecimal("50.1234567890", { maxValue: MAX_RATE_VALUE })).toBe(true);
    expect(isValidPositiveDecimal("50.12345678901", { maxValue: MAX_RATE_VALUE })).toBe(false); // 11 decimals
    expect(isValidPositiveDecimal("1".repeat(21), { maxValue: MAX_RATE_VALUE })).toBe(false); // > 20 chars
    expect(positiveDecimalStringSchema.safeParse("1000000000").success).toBe(true);
    expect(positiveDecimalStringSchema.safeParse("1000000000.1").success).toBe(false);
    expect(positiveDecimalStringSchema.safeParse("0").success).toBe(false);
    expect(positiveDecimalStringSchema.safeParse("00.5").success).toBe(false);
    expect(percentageDecimalStringSchema.safeParse("100").success).toBe(true);
    expect(percentageDecimalStringSchema.safeParse("100.1").success).toBe(false);
  });

  it("gives account custom rate precedence over daily rate", () => {
    expect(
      resolveEffectiveRate({
        currency: "EGP",
        homeCurrency: "EGP",
        customRateToHome: "99",
        dailyRate: { rate: "50", date: "2026-12-17" },
      }),
    ).toEqual({ rate: "1", source: "same", date: null });

    expect(
      resolveEffectiveRate({
        currency: "USD",
        homeCurrency: "EGP",
        customRateToHome: "51.5",
        dailyRate: { rate: "50.25", date: "2026-12-17" },
      }),
    ).toEqual({ rate: "51.5", source: "custom", date: null });

    expect(
      resolveEffectiveRate({
        currency: "USD",
        homeCurrency: "EGP",
        customRateToHome: null,
        dailyRate: { rate: "50.25", date: "2026-12-17" },
      }),
    ).toEqual({ rate: "50.25", source: "daily", date: "2026-12-17" });

    expect(
      resolveEffectiveRate({
        currency: "USD",
        homeCurrency: "EGP",
        customRateToHome: null,
        dailyRate: null,
      }),
    ).toBeNull();
  });

  it("caps account custom rates at 10^6", () => {
    expect(customRateDecimalStringSchema.safeParse("1000000").success).toBe(true);
    expect(customRateDecimalStringSchema.safeParse("1000000.01").success).toBe(false);
  });

  it("resolves pair rates with exact rational inversion/composition and custom rate precedence", () => {
    // 30000 EGP at custom rate 1 USD = 3 EGP must invert to exactly 10000 USD (no intermediate rounding)
    const egpToUsd = resolveCurrencyPairRate({
      fromCurrency: "EGP",
      toCurrency: "USD",
      homeCurrency: "EGP",
      toAccount: { currency: "USD", customRateToHome: "3" },
      dailyRates: [{ base: "USD", quote: "EGP", rate: "50" }],
    });
    expect(egpToUsd).not.toBeNull();
    expect(egpToUsd!.source).toBe("custom");
    expect(
      convertMinorUnitsRational(30000, "EGP", "USD", egpToUsd!.rate),
    ).toBe(10000);

    // Custom rate takes precedence even when neither side is homeCurrency (USD -> EUR via EGP)
    const usdToEur = resolveCurrencyPairRate({
      fromCurrency: "USD",
      toCurrency: "EUR",
      homeCurrency: "EGP",
      fromAccount: { currency: "USD", customRateToHome: "60" },
      toAccount: { currency: "EUR", customRateToHome: "30" },
      dailyRates: [{ base: "USD", quote: "EUR", rate: "0.92" }],
    });
    expect(usdToEur).not.toBeNull();
    expect(usdToEur!.source).toBe("custom");
    expect(
      convertMinorUnitsRational(10000, "USD", "EUR", usdToEur!.rate),
    ).toBe(20000);

    // Paired counter amount forward and inverse
    const usdToEgp = resolveCurrencyPairRate({
      fromCurrency: "USD",
      toCurrency: "EGP",
      homeCurrency: "EGP",
      fromAccount: { currency: "USD", customRateToHome: "3" },
      dailyRates: [],
    })!;
    expect(
      computePairedCounterAmountMinor({
        amountMinor: 10000,
        baseCurrency: "USD",
        accountCurrency: "EGP",
        baseToAccountRate: usdToEgp.rate,
        direction: "baseToAccount",
      }),
    ).toBe(30000);
    expect(
      computePairedCounterAmountMinor({
        amountMinor: 30000,
        baseCurrency: "USD",
        accountCurrency: "EGP",
        baseToAccountRate: usdToEgp.rate,
        direction: "accountToBase",
      }),
    ).toBe(10000);
  });
});
