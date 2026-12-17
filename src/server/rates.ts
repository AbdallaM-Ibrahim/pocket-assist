import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { z } from "zod";
import { isoDateSchema } from "@/domain/dates";
import { positiveDecimalStringSchema } from "@/domain/exchange";
import { currencyCodeSchema, isSupportedCurrency } from "@/domain/money";
import { db } from "./db";
import { exchangeRate } from "./db/schema";
import type { DbOrTx } from "./users";

const FRANKFURTER_RATES_URL = "https://api.frankfurter.dev/v2/rates";
const FRANKFURTER_CURRENCIES_URL = "https://api.frankfurter.dev/v2/currencies";
const FETCH_TIMEOUT_MS = 5000;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes
const CURRENCY_CATALOG_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const frankfurterRateItemSchema = z.object({
  date: isoDateSchema,
  base: currencyCodeSchema,
  quote: currencyCodeSchema,
  rate: z
    .union([z.number().positive(), z.string()])
    .transform((v) => String(v))
    .pipe(positiveDecimalStringSchema),
});

const frankfurterRatesResponseSchema = z.array(frankfurterRateItemSchema);

const frankfurterCurrencyItemSchema = z.object({
  iso_code: z.string(),
  name: z.string().min(1).max(120),
  symbol: z.string().max(20).nullable().optional(),
  type: z.string(),
});

const frankfurterCurrenciesResponseSchema = z.array(
  frankfurterCurrencyItemSchema,
);

export interface StoredRateInfo {
  base: string;
  quote: string;
  rate: string;
  date: string;
  stale: boolean;
}

export interface CurrencyCatalogItem {
  code: string;
  name: string;
  symbol: string | null;
}

// In-memory coalescing & failure cooldown caches (per process).
const inFlightRateFetches = new Map<
  string,
  Promise<{ date: string; rate: string } | null>
>();
const failedRateAttempts = new Map<string, number>();

let currencyCatalogCache: {
  items: CurrencyCatalogItem[];
  fetchedAt: number;
} | null = null;
let inFlightCurrencyCatalog: Promise<CurrencyCatalogItem[] | null> | null =
  null;
let currencyCatalogFailedAt: number | null = null;

function pairKey(base: string, quote: string): string {
  return `${base}->${quote}`;
}

function getTodayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function getStartOfTodayUtc(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

async function fetchRateFromFrankfurterRaw(
  baseCurrency: string,
  quoteCurrency: string,
): Promise<{ date: string; rate: string } | null> {
  if (
    !isSupportedCurrency(baseCurrency) ||
    !isSupportedCurrency(quoteCurrency)
  ) {
    return null;
  }

  const url = new URL(FRANKFURTER_RATES_URL);
  url.searchParams.set("base", baseCurrency);
  url.searchParams.set("quotes", quoteCurrency);

  try {
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });

    if (!response.ok) {
      return null;
    }

    const json: unknown = await response.json();
    const parsed = frankfurterRatesResponseSchema.safeParse(json);
    if (!parsed.success) {
      return null;
    }

    const match = parsed.data.find(
      (item) => item.base === baseCurrency && item.quote === quoteCurrency,
    );
    if (!match) {
      return null;
    }

    return { date: match.date, rate: match.rate };
  } catch {
    return null;
  }
}

/**
 * Fetches a single (base -> quote) rate with in-flight promise coalescing and
 * a 10-minute cooldown after failed attempts so an upstream outage never
 * triggers a network call per request.
 */
async function fetchRateCoalesced(
  baseCurrency: string,
  quoteCurrency: string,
): Promise<{ date: string; rate: string } | null> {
  const key = pairKey(baseCurrency, quoteCurrency);
  const lastFailedAt = failedRateAttempts.get(key);
  if (
    lastFailedAt !== undefined &&
    Date.now() - lastFailedAt < FAILURE_COOLDOWN_MS
  ) {
    return null;
  }

  const existing = inFlightRateFetches.get(key);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const fetched = await fetchRateFromFrankfurterRaw(
      baseCurrency,
      quoteCurrency,
    );
    if (fetched) {
      failedRateAttempts.delete(key);
      const now = new Date();
      await db
        .insert(exchangeRate)
        .values({
          date: fetched.date,
          baseCurrency,
          quoteCurrency,
          rate: fetched.rate,
          fetchedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            exchangeRate.date,
            exchangeRate.baseCurrency,
            exchangeRate.quoteCurrency,
          ],
          set: {
            rate: fetched.rate,
            fetchedAt: now,
          },
        });
    } else {
      failedRateAttempts.set(key, Date.now());
    }
    return fetched;
  })().finally(() => {
    inFlightRateFetches.delete(key);
  });

  inFlightRateFetches.set(key, promise);
  return promise;
}

/**
 * Resolves exchange rates from each requested foreign currency to `quoteCurrency`.
 * Fetches from Frankfurter v2 if no rate was fetched today; coalesces concurrent
 * refreshes, remembers failures for a cooldown, and falls back to the latest
 * stored rate if the fetch fails.
 */
export async function getRatesToHome(
  quoteCurrency: string,
  currencies: readonly string[],
  options?: { conn?: DbOrTx; cacheOnly?: boolean },
): Promise<Map<string, StoredRateInfo>> {
  const result = new Map<string, StoredRateInfo>();

  if (!isSupportedCurrency(quoteCurrency)) {
    return result;
  }

  const uniqueForeign = Array.from(
    new Set(
      currencies.filter(
        (c) => c !== quoteCurrency && isSupportedCurrency(c),
      ),
    ),
  );

  if (uniqueForeign.length === 0) {
    return result;
  }

  const conn = options?.conn ?? db;
  const cacheOnly = options?.cacheOnly ?? false;
  const today = getTodayUtcDate();

  if (cacheOnly) {
    const cachedRows = await conn
      .select()
      .from(exchangeRate)
      .where(
        and(
          eq(exchangeRate.quoteCurrency, quoteCurrency),
          inArray(exchangeRate.baseCurrency, uniqueForeign),
        ),
      )
      .orderBy(desc(exchangeRate.date));

    for (const row of cachedRows) {
      if (!result.has(row.baseCurrency)) {
        result.set(row.baseCurrency, {
          base: row.baseCurrency,
          quote: row.quoteCurrency,
          rate: row.rate,
          date: row.date,
          stale: row.date !== today,
        });
      }
    }
    return result;
  }

  const startOfToday = getStartOfTodayUtc();

  // Check rates already fetched today (handles weekends where Frankfurter returns Friday's date).
  const freshRows = await conn
    .select()
    .from(exchangeRate)
    .where(
      and(
        eq(exchangeRate.quoteCurrency, quoteCurrency),
        inArray(exchangeRate.baseCurrency, uniqueForeign),
        gte(exchangeRate.fetchedAt, startOfToday),
      ),
    )
    .orderBy(desc(exchangeRate.date));

  for (const row of freshRows) {
    if (!result.has(row.baseCurrency)) {
      result.set(row.baseCurrency, {
        base: row.baseCurrency,
        quote: row.quoteCurrency,
        rate: row.rate,
        date: row.date,
        stale: row.date !== today,
      });
    }
  }

  const missing = uniqueForeign.filter((c) => !result.has(c));

  if (missing.length > 0) {
    const fetchedResults = await Promise.all(
      missing.map(async (base) => ({
        base,
        fetched: await fetchRateCoalesced(base, quoteCurrency),
      })),
    );

    const stillMissing: string[] = [];

    for (const { base, fetched } of fetchedResults) {
      if (fetched) {
        result.set(base, {
          base,
          quote: quoteCurrency,
          rate: fetched.rate,
          date: fetched.date,
          stale: fetched.date !== today,
        });
      } else {
        stillMissing.push(base);
      }
    }

    // Fallback to the latest stored rate for any currency whose fetch failed or is in cooldown.
    if (stillMissing.length > 0) {
      const fallbackRows = await conn
        .select()
        .from(exchangeRate)
        .where(
          and(
            eq(exchangeRate.quoteCurrency, quoteCurrency),
            inArray(exchangeRate.baseCurrency, stillMissing),
          ),
        )
        .orderBy(desc(exchangeRate.date));

      for (const row of fallbackRows) {
        if (!result.has(row.baseCurrency)) {
          result.set(row.baseCurrency, {
            base: row.baseCurrency,
            quote: row.quoteCurrency,
            rate: row.rate,
            date: row.date,
            stale: row.date !== today,
          });
        }
      }
    }
  }

  return result;
}

/**
 * Resolves a single daily rate from `baseCurrency` to `quoteCurrency`.
 */
export async function getDailyRate(
  baseCurrency: string,
  quoteCurrency: string,
  options?: { conn?: DbOrTx; cacheOnly?: boolean },
): Promise<StoredRateInfo | null> {
  if (baseCurrency === quoteCurrency) {
    return {
      base: baseCurrency,
      quote: quoteCurrency,
      rate: "1",
      date: getTodayUtcDate(),
      stale: false,
    };
  }
  const map = await getRatesToHome(quoteCurrency, [baseCurrency], options);
  return map.get(baseCurrency) ?? null;
}

function buildFallbackCatalog(
  fallbackCodes: readonly string[],
): CurrencyCatalogItem[] {
  const displayNames =
    typeof Intl.DisplayNames === "function"
      ? new Intl.DisplayNames(["en"], { type: "currency" })
      : null;

  return Array.from(new Set(fallbackCodes))
    .filter(isSupportedCurrency)
    .sort()
    .map((code) => ({
      code,
      name: displayNames?.of(code) ?? code,
      symbol: null,
    }));
}

async function fetchCurrencyCatalogFromFrankfurter(): Promise<
  CurrencyCatalogItem[] | null
> {
  if (
    currencyCatalogFailedAt !== null &&
    Date.now() - currencyCatalogFailedAt < FAILURE_COOLDOWN_MS
  ) {
    return null;
  }

  if (inFlightCurrencyCatalog) {
    return inFlightCurrencyCatalog;
  }

  const promise = (async () => {
    try {
      const response = await fetch(FRANKFURTER_CURRENCIES_URL, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        cache: "no-store",
      });
      if (!response.ok) {
        currencyCatalogFailedAt = Date.now();
        return null;
      }

      const json: unknown = await response.json();
      const parsed = frankfurterCurrenciesResponseSchema.safeParse(json);
      if (!parsed.success) {
        currencyCatalogFailedAt = Date.now();
        return null;
      }

      const items: CurrencyCatalogItem[] = [];
      const seen = new Set<string>();
      for (const entry of parsed.data) {
        if (entry.type !== "currency") continue;
        const code = entry.iso_code.trim().toUpperCase();
        if (!isSupportedCurrency(code) || seen.has(code)) continue;
        seen.add(code);
        items.push({
          code,
          name: entry.name.trim(),
          symbol: entry.symbol ?? null,
        });
      }

      items.sort((a, b) => a.code.localeCompare(b.code));
      currencyCatalogCache = { items, fetchedAt: Date.now() };
      currencyCatalogFailedAt = null;
      return items;
    } catch {
      currencyCatalogFailedAt = Date.now();
      return null;
    }
  })().finally(() => {
    inFlightCurrencyCatalog = null;
  });

  inFlightCurrencyCatalog = promise;
  return promise;
}

/**
 * Returns the catalog of currencies offered by Frankfurter v2 (cached for 24h),
 * falling back to `fallbackCodes` (e.g. the user's active currencies) if the
 * upstream fetch fails.
 */
export async function listAvailableCurrencies(
  fallbackCodes: readonly string[],
): Promise<{ currencies: CurrencyCatalogItem[]; fromFallback: boolean }> {
  if (
    currencyCatalogCache &&
    Date.now() - currencyCatalogCache.fetchedAt < CURRENCY_CATALOG_TTL_MS
  ) {
    return { currencies: currencyCatalogCache.items, fromFallback: false };
  }

  const fetched = await fetchCurrencyCatalogFromFrankfurter();
  if (fetched && fetched.length > 0) {
    return { currencies: fetched, fromFallback: false };
  }

  if (currencyCatalogCache && currencyCatalogCache.items.length > 0) {
    return { currencies: currencyCatalogCache.items, fromFallback: true };
  }

  return {
    currencies: buildFallbackCatalog(fallbackCodes),
    fromFallback: true,
  };
}
