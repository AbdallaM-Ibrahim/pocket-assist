"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeImpliedRate,
  computePairedCounterAmountMinor,
  convertMinorUnitsRational,
  resolveCurrencyPairRate,
  type AccountRateContext,
  type RateQuote,
  type ResolvedPairRate,
} from "@/domain/exchange";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type { ApiRate } from "@/lib/api-types";

export interface UsePairedAmountsOptions {
  /** Base / source currency (e.g. recurring item currency, transaction originalCurrency, or transfer source currency). */
  baseCurrency: string;
  /** Counter / account currency (e.g. selected account currency, or transfer destination currency). */
  counterCurrency: string;
  homeCurrency: string;
  baseAccount?: AccountRateContext | null;
  counterAccount?: AccountRateContext | null;
  initialRates: readonly ApiRate[];
  initialBaseMinor: number;
  initialCounterMinor?: number | null;
  /** When false, skips on-demand rate fetching. */
  enabled?: boolean;
}

/**
 * Shared paired-amounts hook (F10) used by RecurringConfirmSheet, ActivityList
 * editor, and QuickEntrySheet transfers.
 * - Uses the single domain rational rate resolver (`resolveCurrencyPairRate`).
 * - Editing either side recomputes the other until both are edited by hand.
 * - Switching the counter account resets the counter amount and recomputes it
 *   from the preserved base amount (never saving a typed EGP figure as EUR).
 */
export function usePairedAmounts({
  baseCurrency,
  counterCurrency,
  homeCurrency,
  baseAccount = null,
  counterAccount = null,
  initialRates,
  initialBaseMinor,
  initialCounterMinor = null,
  enabled = true,
}: UsePairedAmountsOptions) {
  const baseDigits = getCurrencyFractionDigits(baseCurrency);
  const counterDigits = getCurrencyFractionDigits(counterCurrency);
  const isCrossCurrency = baseCurrency !== counterCurrency;

  const [rates, setRates] = useState<ApiRate[]>(() => [...initialRates]);
  const [baseInput, setBaseInput] = useState<string>(() =>
    initialBaseMinor > 0
      ? minorUnitsToDecimalString(initialBaseMinor, baseDigits)
      : "",
  );

  const resolveFor = useCallback(
    (
      fromCurr: string,
      toCurr: string,
      fromAcc: AccountRateContext | null,
      toAcc: AccountRateContext | null,
      rateList: readonly RateQuote[],
    ): ResolvedPairRate | null =>
      resolveCurrencyPairRate({
        fromCurrency: fromCurr,
        toCurrency: toCurr,
        homeCurrency,
        fromAccount: fromAcc,
        toAccount: toAcc,
        dailyRates: rateList,
      }),
    [homeCurrency],
  );

  const [counterInput, setCounterInput] = useState<string>(() => {
    if (!isCrossCurrency) {
      return initialBaseMinor > 0
        ? minorUnitsToDecimalString(initialBaseMinor, baseDigits)
        : "";
    }
    if (initialCounterMinor !== null && initialCounterMinor > 0) {
      return minorUnitsToDecimalString(initialCounterMinor, counterDigits);
    }
    if (initialBaseMinor <= 0) return "";
    const resolved = resolveCurrencyPairRate({
      fromCurrency: baseCurrency,
      toCurrency: counterCurrency,
      homeCurrency,
      fromAccount: baseAccount,
      toAccount: counterAccount,
      dailyRates: initialRates,
    });
    if (!resolved) return "";
    try {
      const converted = convertMinorUnitsRational(
        initialBaseMinor,
        baseCurrency,
        counterCurrency,
        resolved.rate,
      );
      return minorUnitsToDecimalString(converted, counterDigits);
    } catch {
      return "";
    }
  });

  const [baseEdited, setBaseEdited] = useState(false);
  const [counterEdited, setCounterEdited] = useState(
    initialCounterMinor !== null && initialCounterMinor > 0,
  );

  const resolvedRate = useMemo(
    () =>
      isCrossCurrency
        ? resolveFor(
            baseCurrency,
            counterCurrency,
            baseAccount,
            counterAccount,
            rates,
          )
        : null,
    [
      isCrossCurrency,
      resolveFor,
      baseCurrency,
      counterCurrency,
      baseAccount,
      counterAccount,
      rates,
    ],
  );

  // Fetch missing pair rate on demand when currencies differ.
  useEffect(() => {
    if (!enabled || !isCrossCurrency || resolvedRate) return;
    let cancelled = false;
    void fetch(
      `/api/v1/rates?base=${encodeURIComponent(baseCurrency)}&quote=${encodeURIComponent(counterCurrency)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { rates?: ApiRate[] } | null) => {
        if (cancelled || !data?.rates?.length) return;
        const fetched = data.rates[0];
        const nextRates = [...rates, fetched];
        setRates(nextRates);
        if (!counterEdited) {
          const baseMinor = parseDecimalToMinorUnits(baseInput, baseCurrency);
          const nextResolved = resolveFor(
            baseCurrency,
            counterCurrency,
            baseAccount,
            counterAccount,
            nextRates,
          );
          if (baseMinor && baseMinor > 0 && nextResolved) {
            try {
              const converted = computePairedCounterAmountMinor({
                amountMinor: baseMinor,
                baseCurrency,
                accountCurrency: counterCurrency,
                baseToAccountRate: nextResolved.rate,
                direction: "baseToAccount",
              });
              setCounterInput(
                minorUnitsToDecimalString(converted, counterDigits),
              );
            } catch {
              // ignore
            }
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    isCrossCurrency,
    resolvedRate,
    baseCurrency,
    counterCurrency,
    counterEdited,
    baseInput,
    rates,
    resolveFor,
    baseAccount,
    counterAccount,
    counterDigits,
  ]);

  const parsedBaseMinor = useMemo(
    () => parseDecimalToMinorUnits(baseInput, baseCurrency),
    [baseInput, baseCurrency],
  );

  const parsedCounterMinor = useMemo(
    () => parseDecimalToMinorUnits(counterInput, counterCurrency),
    [counterInput, counterCurrency],
  );

  const impliedRate = useMemo(() => {
    if (
      !isCrossCurrency ||
      !parsedBaseMinor ||
      parsedBaseMinor <= 0 ||
      !parsedCounterMinor ||
      parsedCounterMinor <= 0
    ) {
      return null;
    }
    try {
      return computeImpliedRate(
        parsedBaseMinor,
        baseCurrency,
        parsedCounterMinor,
        counterCurrency,
      );
    } catch {
      return null;
    }
  }, [
    isCrossCurrency,
    parsedBaseMinor,
    parsedCounterMinor,
    baseCurrency,
    counterCurrency,
  ]);

  const setBaseValue = useCallback(
    (nextVal: string) => {
      setBaseInput(nextVal);
      setBaseEdited(true);
      if (!isCrossCurrency) {
        setCounterInput(nextVal);
        return;
      }
      if (!counterEdited && resolvedRate) {
        const baseMinor = parseDecimalToMinorUnits(nextVal, baseCurrency);
        if (baseMinor && baseMinor > 0) {
          try {
            const converted = computePairedCounterAmountMinor({
              amountMinor: baseMinor,
              baseCurrency,
              accountCurrency: counterCurrency,
              baseToAccountRate: resolvedRate.rate,
              direction: "baseToAccount",
            });
            setCounterInput(
              minorUnitsToDecimalString(converted, counterDigits),
            );
          } catch {
            // ignore
          }
        } else {
          setCounterInput("");
        }
      }
    },
    [
      isCrossCurrency,
      counterEdited,
      resolvedRate,
      baseCurrency,
      counterCurrency,
      counterDigits,
    ],
  );

  const setCounterValue = useCallback(
    (nextVal: string) => {
      setCounterInput(nextVal);
      setCounterEdited(true);
      if (!isCrossCurrency) return;
      if (!baseEdited && resolvedRate) {
        const accMinor = parseDecimalToMinorUnits(nextVal, counterCurrency);
        if (accMinor && accMinor > 0) {
          try {
            const baseMinor = computePairedCounterAmountMinor({
              amountMinor: accMinor,
              baseCurrency,
              accountCurrency: counterCurrency,
              baseToAccountRate: resolvedRate.rate,
              direction: "accountToBase",
            });
            setBaseInput(minorUnitsToDecimalString(baseMinor, baseDigits));
          } catch {
            // ignore
          }
        }
      }
    },
    [
      isCrossCurrency,
      baseEdited,
      resolvedRate,
      baseCurrency,
      counterCurrency,
      baseDigits,
    ],
  );

  /**
   * Call whenever the source or counter account changes: resets `counterEdited`,
   * clears the old counter amount, and recomputes using the NEW base and counter
   * accounts (U1).
   */
  const resetForCounterAccount = useCallback(
    (
      nextCounterAcc: AccountRateContext | null,
      nextBaseAcc?: AccountRateContext | null,
    ) => {
      setCounterEdited(false);
      const effectiveBaseAcc =
        nextBaseAcc !== undefined ? nextBaseAcc : baseAccount;
      const effectiveBaseCurrency =
        effectiveBaseAcc?.currency ?? baseCurrency;

      if (!nextCounterAcc) {
        setCounterInput("");
        return;
      }
      if (nextCounterAcc.currency === effectiveBaseCurrency) {
        setCounterInput(baseInput);
        return;
      }
      const baseMinor = parseDecimalToMinorUnits(
        baseInput,
        effectiveBaseCurrency,
      );
      const nextRate = resolveFor(
        effectiveBaseCurrency,
        nextCounterAcc.currency,
        effectiveBaseAcc,
        nextCounterAcc,
        rates,
      );
      if (baseMinor && baseMinor > 0 && nextRate) {
        try {
          const converted = computePairedCounterAmountMinor({
            amountMinor: baseMinor,
            baseCurrency: effectiveBaseCurrency,
            accountCurrency: nextCounterAcc.currency,
            baseToAccountRate: nextRate.rate,
            direction: "baseToAccount",
          });
          setCounterInput(
            minorUnitsToDecimalString(
              converted,
              getCurrencyFractionDigits(nextCounterAcc.currency),
            ),
          );
          return;
        } catch {
          // fall through to clear
        }
      }
      setCounterInput("");
    },
    [baseCurrency, baseInput, baseAccount, rates, resolveFor],
  );

  return {
    isCrossCurrency,
    baseInput,
    counterInput,
    parsedBaseMinor,
    parsedCounterMinor,
    resolvedRate,
    impliedRate,
    setBaseValue,
    setCounterValue,
    resetForCounterAccount,
  };
}
