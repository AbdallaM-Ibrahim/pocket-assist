import { z } from "zod";

export const DEFAULT_ACTIVE_CURRENCIES = ["EGP", "USD", "EUR"] as const;

/** Maximum allowed single amount in minor units (10^13). */
export const MAX_AMOUNT_MINOR = 10_000_000_000_000;

export const signedAmountMinorSchema = z
  .number()
  .int()
  .min(-MAX_AMOUNT_MINOR)
  .max(MAX_AMOUNT_MINOR);

export const nonNegativeAmountMinorSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_AMOUNT_MINOR);

export const positiveAmountMinorSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_AMOUNT_MINOR);

/**
 * Shared text validator that rejects NUL (\u0000) characters.
 */
export function safeTextSchema(maxLength: number, minLength = 0) {
  let schema = z
    .string()
    .trim()
    .max(maxLength)
    .refine((val) => !val.includes("\0"), "Text must not contain NUL bytes");
  if (minLength > 0) {
    schema = z
      .string()
      .trim()
      .min(minLength)
      .max(maxLength)
      .refine((val) => !val.includes("\0"), "Text must not contain NUL bytes");
  }
  return schema;
}

/**
 * Safely narrows a BigInt to a JS safe integer, throwing RangeError on overflow.
 */
export function toSafeInteger(value: bigint, label = "Value"): number {
  if (
    value > BigInt(Number.MAX_SAFE_INTEGER) ||
    value < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new RangeError(`${label} exceeds safe integer range`);
  }
  return Number(value);
}

let supportedCurrenciesCache: ReadonlySet<string> | null = null;

function getSupportedCurrencies(): ReadonlySet<string> {
  if (!supportedCurrenciesCache) {
    supportedCurrenciesCache = new Set(Intl.supportedValuesOf("currency"));
  }
  return supportedCurrenciesCache;
}

/**
 * Checks whether a string is a valid 3-letter ISO 4217 currency code supported
 * by the runtime's Intl API.
 */
export function isSupportedCurrency(code: string): boolean {
  return /^[A-Z]{3}$/.test(code) && getSupportedCurrencies().has(code);
}

/**
 * Shared Zod validator for ISO 4217 currency codes.
 */
export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isSupportedCurrency, "Unsupported ISO 4217 currency code");

/**
 * Returns the standard number of decimal places for an ISO 4217 currency code
 * using Intl.NumberFormat (defaults to 2 if unavailable).
 */
export function getCurrencyFractionDigits(
  currency: string,
  locale = "en",
): number {
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  });
  return formatter.resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * Converts an integer minor-unit amount to an exact decimal string without
 * floating-point division.
 */
export function minorUnitsToDecimalString(
  minorUnits: number,
  fractionDigits: number,
): string {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new RangeError(
      `minorUnits must be a safe integer, received: ${minorUnits}`,
    );
  }
  if (!Number.isInteger(fractionDigits) || fractionDigits < 0) {
    throw new RangeError(
      `fractionDigits must be a non-negative integer, received: ${fractionDigits}`,
    );
  }

  const isNegative = minorUnits < 0;
  const digits = String(Math.abs(minorUnits));

  if (fractionDigits === 0) {
    return `${isNegative ? "-" : ""}${digits}`;
  }

  const padded = digits.padStart(fractionDigits + 1, "0");
  const integerPart = padded.slice(0, padded.length - fractionDigits);
  const fractionalPart = padded.slice(padded.length - fractionDigits);
  return `${isNegative ? "-" : ""}${integerPart}.${fractionalPart}`;
}

/**
 * Parses a decimal string (e.g. "125.50") into integer minor units for the
 * given currency without binary floating-point arithmetic.
 * Returns null if the input is invalid or has more fractional digits than the currency supports.
 */
export function parseDecimalToMinorUnits(
  input: string,
  currency: string,
): number | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 30) {
    return null;
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }

  const fractionDigits = getCurrencyFractionDigits(currency);
  const isNegative = trimmed.startsWith("-");
  const unsigned = isNegative ? trimmed.slice(1) : trimmed;
  const [intPart = "0", fracPart = ""] = unsigned.split(".");

  if (fracPart.length > fractionDigits) {
    return null;
  }

  const paddedFrac = fracPart.padEnd(fractionDigits, "0");
  const combined = BigInt(`${intPart}${paddedFrac}`);
  const signed = isNegative ? -combined : combined;

  if (
    signed > BigInt(Number.MAX_SAFE_INTEGER) ||
    signed < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    return null;
  }

  return Number(signed);
}

/**
 * Checks whether a raw decimal input string would exceed `MAX_AMOUNT_MINOR`
 * when parsed for `currency` (E11).
 * Partial typing states (empty, "-", trailing ".") are evaluated by stripping
 * a trailing decimal point. Non-numeric strings return false (not a limit hit).
 */
export function exceedsMaxAmount(input: string, currency: string): boolean {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") {
    return false;
  }
  const normalized = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    return false;
  }
  const fractionDigits = getCurrencyFractionDigits(currency);
  const isNegative = normalized.startsWith("-");
  const unsigned = isNegative ? normalized.slice(1) : normalized;
  const [intPart = "0", fracPart = ""] = unsigned.split(".");
  if (fracPart.length > fractionDigits) {
    return false;
  }
  const paddedFrac = fracPart.padEnd(fractionDigits, "0");
  const combined = BigInt(`${intPart}${paddedFrac}`);
  return combined > BigInt(MAX_AMOUNT_MINOR);
}

/**
 * Formats an integer minor-unit amount and ISO currency code for display.
 * Uses exact decimal strings so any safe integer formats without float drift.
 * Throws if minorUnits is not a safe integer.
 */
export function formatMoney(
  minorUnits: number,
  currency: string,
  locale = "en",
): string {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new RangeError(
      `minorUnits must be a safe integer, received: ${minorUnits}`,
    );
  }

  const fractionDigits = getCurrencyFractionDigits(currency, locale);
  const decimalString = minorUnitsToDecimalString(minorUnits, fractionDigits);

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(decimalString as Intl.StringNumericLiteral);
}
