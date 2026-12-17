import { z } from "zod";
import { getCurrencyFractionDigits, toSafeInteger } from "./money";

export const MAX_DECIMAL_STRING_LENGTH = 20;
export const MAX_DECIMAL_FRACTION_DIGITS = 10;
export const MAX_RATE_VALUE = BigInt(1_000_000_000); // 10^9
export const MAX_CUSTOM_RATE_VALUE = BigInt(1_000_000); // 10^6
export const MAX_PERCENTAGE_VALUE = BigInt(100);

export interface PositiveDecimalOptions {
  maxLength?: number;
  maxFractionDigits?: number;
  maxValue?: bigint;
}

/**
 * Linear-time validator for positive decimal strings (no backtracking regex).
 * Enforces string length and fractional-digit caps before any BigInt work.
 */
export function isValidPositiveDecimal(
  raw: string,
  options: PositiveDecimalOptions = {},
): boolean {
  const maxLength = options.maxLength ?? MAX_DECIMAL_STRING_LENGTH;
  const maxFractionDigits =
    options.maxFractionDigits ?? MAX_DECIMAL_FRACTION_DIGITS;
  const maxValue = options.maxValue;

  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return false;
  }

  let dotIndex = -1;
  let hasNonZeroDigit = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed.charCodeAt(i);
    if (ch === 46) {
      // '.'
      if (dotIndex !== -1 || i === 0 || i === trimmed.length - 1) {
        return false;
      }
      dotIndex = i;
    } else if (ch >= 48 && ch <= 57) {
      if (ch !== 48) {
        hasNonZeroDigit = true;
      }
    } else {
      return false;
    }
  }

  if (!hasNonZeroDigit) {
    return false;
  }

  const intPart = dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? "" : trimmed.slice(dotIndex + 1);

  if (intPart.length > 1 && intPart.charCodeAt(0) === 48) {
    return false;
  }
  if (fracPart.length > maxFractionDigits) {
    return false;
  }

  if (maxValue !== undefined) {
    const intVal = BigInt(intPart);
    if (intVal > maxValue) {
      return false;
    }
    if (intVal === maxValue) {
      for (let i = 0; i < fracPart.length; i++) {
        if (fracPart.charCodeAt(i) !== 48) {
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Shared Zod validator for positive exchange rate decimal strings
 * (<= 20 chars, <= 10 fractional digits, <= 10^9).
 */
export const positiveDecimalStringSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidPositiveDecimal(val, { maxValue: MAX_RATE_VALUE }),
    "Must be a positive decimal number (max 10^9, at most 10 decimals)",
  );

/**
 * Shared Zod validator for account custom rates (capped at 10^6).
 */
export const customRateDecimalStringSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidPositiveDecimal(val, { maxValue: MAX_CUSTOM_RATE_VALUE }),
    "Must be a positive decimal number (max 10^6, at most 10 decimals)",
  );

/**
 * Shared Zod validator for certificate percentage strings
 * (<= 20 chars, <= 10 fractional digits, <= 100).
 */
export const percentageDecimalStringSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidPositiveDecimal(val, { maxValue: MAX_PERCENTAGE_VALUE }),
    "Must be a positive percentage up to 100",
  );

function pow10(exp: number): bigint {
  return BigInt(`1${"0".repeat(exp)}`);
}

export function parseDecimalToFraction(
  decimalStr: string,
  options: PositiveDecimalOptions = { maxValue: MAX_RATE_VALUE },
): {
  numerator: bigint;
  denominator: bigint;
} {
  const trimmed = decimalStr.trim();
  if (!isValidPositiveDecimal(trimmed, options)) {
    throw new RangeError(`Invalid positive decimal string: ${decimalStr}`);
  }
  const dotIndex = trimmed.indexOf(".");
  const intPart = dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex);
  const fracPart = dotIndex === -1 ? "" : trimmed.slice(dotIndex + 1);
  const scale = pow10(fracPart.length);
  const numerator = BigInt(`${intPart}${fracPart}`);
  return { numerator, denominator: scale };
}

/**
 * Exact BigInt division with half-away-from-zero rounding (standard commercial
 * rounding to the nearest integer minor unit: 0.5 rounds away from zero).
 */
export function divideRoundHalfAwayFromZero(
  numerator: bigint,
  denominator: bigint,
): bigint {
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  const TWO = BigInt(2);
  if (denominator <= ZERO) {
    throw new RangeError("Denominator must be positive");
  }
  const isNegative = numerator < ZERO;
  const absNum = isNegative ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const rounded = remainder * TWO >= denominator ? quotient + ONE : quotient;
  return isNegative ? -rounded : rounded;
}

export interface RationalRate {
  numerator: bigint;
  denominator: bigint;
}

export function invertRationalRate(rate: RationalRate): RationalRate {
  const ZERO = BigInt(0);
  if (rate.numerator <= ZERO || rate.denominator <= ZERO) {
    throw new RangeError("Rational rate must be positive");
  }
  return { numerator: rate.denominator, denominator: rate.numerator };
}

export function composeRationalRates(
  aToB: RationalRate,
  bToC: RationalRate,
): RationalRate {
  const ZERO = BigInt(0);
  if (
    aToB.numerator <= ZERO ||
    aToB.denominator <= ZERO ||
    bToC.numerator <= ZERO ||
    bToC.denominator <= ZERO
  ) {
    throw new RangeError("Rational rates must be positive");
  }
  return {
    numerator: aToB.numerator * bToC.numerator,
    denominator: aToB.denominator * bToC.denominator,
  };
}

/**
 * Formats an exact positive rational rate as a decimal string for display,
 * expanding precision if needed so tiny rates never round to "0".
 */
export function rationalRateToDecimalString(
  rate: RationalRate,
  precision = 6,
): string {
  const ZERO = BigInt(0);
  if (rate.numerator <= ZERO || rate.denominator <= ZERO) {
    throw new RangeError("Rational rate must be positive");
  }
  let p = precision;
  let scaled = divideRoundHalfAwayFromZero(
    rate.numerator * pow10(p),
    rate.denominator,
  );
  while (scaled === ZERO && p < 10) {
    p += 2;
    scaled = divideRoundHalfAwayFromZero(
      rate.numerator * pow10(p),
      rate.denominator,
    );
  }
  if (scaled === ZERO) {
    return `0.${"0".repeat(p - 1)}1`;
  }
  return formatScaledBigInt(scaled, p);
}

/**
 * Converts integer minor units from one currency to another using an exact
 * rational rate (1 fromCurrency = (numerator / denominator) toCurrency) with
 * a single final half-away-from-zero rounding.
 */
export function convertMinorUnitsRational(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rate: RationalRate,
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(
      `amountMinor must be a safe integer, received: ${amountMinor}`,
    );
  }
  if (amountMinor === 0) {
    return 0;
  }

  const fromDigits = getCurrencyFractionDigits(fromCurrency);
  const toDigits = getCurrencyFractionDigits(toCurrency);
  const numerator = BigInt(amountMinor) * rate.numerator * pow10(toDigits);
  const denominator = rate.denominator * pow10(fromDigits);

  const result = divideRoundHalfAwayFromZero(numerator, denominator);
  return toSafeInteger(result, "Converted amount");
}

/**
 * Converts integer minor units from one currency to another using an exact
 * decimal string rate (where 1 unit of fromCurrency = rate units of toCurrency).
 * Uses BigInt rational arithmetic with half-away-from-zero rounding so binary
 * floating-point errors never reach stored or displayed minor units.
 */
export function convertMinorUnits(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rateDecimal: string,
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(
      `amountMinor must be a safe integer, received: ${amountMinor}`,
    );
  }
  if (amountMinor === 0) {
    return 0;
  }

  const rate = parseDecimalToFraction(rateDecimal);
  return convertMinorUnitsRational(amountMinor, fromCurrency, toCurrency, rate);
}

function formatScaledBigInt(scaled: bigint, precision: number): string {
  const scale = pow10(precision);
  const intPart = scaled / scale;
  const fracPart = (scaled % scale).toString().padStart(precision, "0");
  const trimmedFrac = fracPart.replace(/0+$/, "");
  return trimmedFrac ? `${intPart}.${trimmedFrac}` : `${intPart}`;
}

/**
 * Computes the implied exchange rate (1 fromCurrency = rate toCurrency) from
 * two positive minor-unit amounts as a decimal string using exact BigInt
 * arithmetic. Expands precision automatically for tiny rates so it never
 * rounds to "0".
 */
export function computeImpliedRate(
  fromAmountMinor: number,
  fromCurrency: string,
  toAmountMinor: number,
  toCurrency: string,
  precision = 6,
): string {
  if (
    !Number.isSafeInteger(fromAmountMinor) ||
    fromAmountMinor <= 0 ||
    !Number.isSafeInteger(toAmountMinor) ||
    toAmountMinor <= 0
  ) {
    throw new RangeError("Both amounts must be positive safe integers");
  }

  const fromDigits = getCurrencyFractionDigits(fromCurrency);
  const toDigits = getCurrencyFractionDigits(toCurrency);

  const baseNumerator = BigInt(toAmountMinor) * pow10(fromDigits);
  const denominator = BigInt(fromAmountMinor) * pow10(toDigits);

  // Start at `precision` fractional digits; if that rounds to 0, expand until
  // we get at least 4 significant digits (never returning "0").
  const ZERO = BigInt(0);
  let p = precision;
  let scaled = divideRoundHalfAwayFromZero(
    baseNumerator * pow10(p),
    denominator,
  );
  if (scaled === ZERO) {
    // Find first non-zero decimal place
    while (scaled === ZERO && p < 18) {
      p += 2;
      scaled = divideRoundHalfAwayFromZero(
        baseNumerator * pow10(p),
        denominator,
      );
    }
    // Give 3 extra significant digits if we had to expand
    if (scaled > ZERO && scaled < BigInt(1000) && p <= 15) {
      p += 3;
      scaled = divideRoundHalfAwayFromZero(
        baseNumerator * pow10(p),
        denominator,
      );
    }
  }

  if (scaled === ZERO) {
    // Extremely tiny ratio fallback: represent with 1 at the last digit
    return `0.${"0".repeat(p - 1)}1`;
  }

  return formatScaledBigInt(scaled, p);
}

/**
 * Inverts a positive decimal rate string (returns 1 / rate) using exact BigInt
 * arithmetic, expanding precision if needed so it never returns "0".
 */
export function invertDecimalRate(rateDecimal: string, precision = 6): string {
  const { numerator, denominator } = parseDecimalToFraction(rateDecimal);
  const ZERO = BigInt(0);
  let p = precision;
  let scaled = divideRoundHalfAwayFromZero(denominator * pow10(p), numerator);
  while (scaled === ZERO && p < 10) {
    p += 2;
    scaled = divideRoundHalfAwayFromZero(denominator * pow10(p), numerator);
  }
  if (scaled === ZERO) {
    return `0.${"0".repeat(p - 1)}1`;
  }
  return formatScaledBigInt(scaled, p);
}

export interface DailyRateRef {
  rate: string;
  date: string;
}

export interface EffectiveRateResult {
  rate: string;
  source: "same" | "custom" | "daily";
  date: string | null;
}

/**
 * Resolves the effective exchange rate from an account's currency to the user's
 * home currency. Custom account rate takes precedence over the daily rate.
 */
export function resolveEffectiveRate(params: {
  currency: string;
  homeCurrency: string;
  customRateToHome?: string | null;
  dailyRate?: DailyRateRef | null;
}): EffectiveRateResult | null {
  if (params.currency === params.homeCurrency) {
    return { rate: "1", source: "same", date: null };
  }
  if (params.customRateToHome) {
    return { rate: params.customRateToHome, source: "custom", date: null };
  }
  if (params.dailyRate) {
    return {
      rate: params.dailyRate.rate,
      source: "daily",
      date: params.dailyRate.date,
    };
  }
  return null;
}

export interface RateQuote {
  base: string;
  quote: string;
  rate: string;
}

export interface AccountRateContext {
  currency: string;
  customRateToHome?: string | null;
}

export interface ResolvedPairRate {
  rate: RationalRate;
  decimalRate: string;
  source: "same" | "custom" | "daily";
}

function tryParseRate(rateStr: string | null | undefined): RationalRate | null {
  if (!rateStr) return null;
  try {
    return parseDecimalToFraction(rateStr);
  } catch {
    return null;
  }
}

function findDailyRationalRate(
  fromCurrency: string,
  toCurrency: string,
  dailyRates: readonly RateQuote[],
): RationalRate | null {
  if (fromCurrency === toCurrency) {
    return { numerator: BigInt(1), denominator: BigInt(1) };
  }
  const direct = dailyRates.find(
    (r) => r.base === fromCurrency && r.quote === toCurrency,
  );
  if (direct) {
    const parsed = tryParseRate(direct.rate);
    if (parsed) return parsed;
  }
  const inverse = dailyRates.find(
    (r) => r.base === toCurrency && r.quote === fromCurrency,
  );
  if (inverse) {
    const parsed = tryParseRate(inverse.rate);
    if (parsed) return invertRationalRate(parsed);
  }
  return null;
}

/**
 * Shared exact rational rate resolver between any two currencies.
 * - Account custom rates take precedence over daily rates, including when
 *   neither side is the home currency (composing through `homeCurrency`).
 * - Uses exact rational inversion and composition with no intermediate rounding.
 */
export function resolveCurrencyPairRate(params: {
  fromCurrency: string;
  toCurrency: string;
  homeCurrency: string;
  fromAccount?: AccountRateContext | null;
  toAccount?: AccountRateContext | null;
  dailyRates: readonly RateQuote[];
}): ResolvedPairRate | null {
  const {
    fromCurrency,
    toCurrency,
    homeCurrency,
    fromAccount,
    toAccount,
    dailyRates,
  } = params;

  if (fromCurrency === toCurrency) {
    return {
      rate: { numerator: BigInt(1), denominator: BigInt(1) },
      decimalRate: "1",
      source: "same",
    };
  }

  const fromCustom =
    fromAccount &&
    fromAccount.currency === fromCurrency &&
    fromCurrency !== homeCurrency
      ? tryParseRate(fromAccount.customRateToHome)
      : null;

  const toCustom =
    toAccount &&
    toAccount.currency === toCurrency &&
    toCurrency !== homeCurrency
      ? tryParseRate(toAccount.customRateToHome)
      : null;

  // If either account has a custom rate, resolve via home currency using exact rationals.
  if (fromCustom || toCustom) {
    const fromToHome =
      fromCurrency === homeCurrency
        ? { numerator: BigInt(1), denominator: BigInt(1) }
        : (fromCustom ??
          findDailyRationalRate(fromCurrency, homeCurrency, dailyRates));

    const toToHome =
      toCurrency === homeCurrency
        ? { numerator: BigInt(1), denominator: BigInt(1) }
        : (toCustom ??
          findDailyRationalRate(toCurrency, homeCurrency, dailyRates));

    if (fromToHome && toToHome) {
      const composed = composeRationalRates(
        fromToHome,
        invertRationalRate(toToHome),
      );
      return {
        rate: composed,
        decimalRate: rationalRateToDecimalString(composed),
        source: "custom",
      };
    }
  }

  // Direct or inverse daily pair rate.
  const directOrInverse = findDailyRationalRate(
    fromCurrency,
    toCurrency,
    dailyRates,
  );
  if (directOrInverse) {
    return {
      rate: directOrInverse,
      decimalRate: rationalRateToDecimalString(directOrInverse),
      source: "daily",
    };
  }

  // Compose through home currency when both legs have daily rates.
  if (fromCurrency !== homeCurrency && toCurrency !== homeCurrency) {
    const fromToHome = findDailyRationalRate(
      fromCurrency,
      homeCurrency,
      dailyRates,
    );
    const toToHome = findDailyRationalRate(
      toCurrency,
      homeCurrency,
      dailyRates,
    );
    if (fromToHome && toToHome) {
      const composed = composeRationalRates(
        fromToHome,
        invertRationalRate(toToHome),
      );
      return {
        rate: composed,
        decimalRate: rationalRateToDecimalString(composed),
        source: "daily",
      };
    }
  }

  return null;
}

/**
 * Shared paired-amount conversion rule: given an amount in `fromCurrency` and
 * the resolved rational rate `fromCurrency -> toCurrency` (or its inverse when
 * `direction === "inverse"`), returns the rounded minor-unit amount in the
 * counter currency with a single final rounding.
 */
export function computePairedCounterAmountMinor(params: {
  amountMinor: number;
  baseCurrency: string;
  accountCurrency: string;
  baseToAccountRate: RationalRate;
  direction: "baseToAccount" | "accountToBase";
}): number {
  if (params.direction === "baseToAccount") {
    return convertMinorUnitsRational(
      params.amountMinor,
      params.baseCurrency,
      params.accountCurrency,
      params.baseToAccountRate,
    );
  }
  return convertMinorUnitsRational(
    params.amountMinor,
    params.accountCurrency,
    params.baseCurrency,
    invertRationalRate(params.baseToAccountRate),
  );
}
