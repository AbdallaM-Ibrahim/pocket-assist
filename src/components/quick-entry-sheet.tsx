"use client";

import { ChevronDown, ChevronUp, Delete } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  computeImpliedRate,
  convertMinorUnits,
  convertMinorUnitsRational,
  isValidPositiveDecimal,
  MAX_RATE_VALUE,
  resolveCurrencyPairRate,
} from "@/domain/exchange";
import {
  formatMoney,
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type {
  ApiAccountOption,
  ApiCategory,
  ApiPlanSummary,
  ApiRate,
} from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface QuickEntrySheetProps {
  open: boolean;
  todayIso: string;
  onClose: () => void;
  onAnnounce: (message: string) => void;
}

const KEYPAD_KEYS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  ".",
  "0",
  "back",
] as const;

export function QuickEntrySheet({
  open,
  todayIso,
  onClose,
  onAnnounce,
}: QuickEntrySheetProps) {
  const t = useTranslations("quickEntry");

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t("title")}
      variant="sheet"
    >
      {open ? (
        <QuickEntryForm
          todayIso={todayIso}
          onClose={onClose}
          onAnnounce={onAnnounce}
        />
      ) : null}
    </ModalDialog>
  );
}

function QuickEntryForm({
  todayIso,
  onClose,
  onAnnounce,
}: {
  todayIso: string;
  onClose: () => void;
  onAnnounce: (message: string) => void;
}) {
  const router = useRouter();
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const t = useTranslations("quickEntry");
  const tCommon = useTranslations("common");
  const tAmount = useTranslations("amount");

  const morePanelId = useId();
  const accountSelectId = useId();
  const toAccountSelectId = useId();
  const dateInputId = useId();
  const noteInputId = useId();
  const receivedInputId = useId();
  const rateInputId = useId();

  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<ApiAccountOption[]>([]);
  const [categories, setCategories] = useState<ApiCategory[]>([]);
  const [quickEntryIds, setQuickEntryIds] = useState<string[]>([]);
  const [rates, setRates] = useState<ApiRate[]>([]);
  const [homeCurrency, setHomeCurrency] = useState("EGP");
  const [safeToSpendMinor, setSafeToSpendMinor] = useState<number | null>(null);
  const [serverToday, setServerToday] = useState(todayIso);

  const [type, setType] = useState<"expense" | "income" | "transfer">(
    "expense",
  );
  const [amountInput, setAmountInput] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");
  const [accountId, setAccountId] = useState<string>("");
  const [destinationAccountId, setDestinationAccountId] = useState<string>("");
  const [receivedInput, setReceivedInput] = useState("");
  const [rateInput, setRateInput] = useState<string | null>(null);
  const [dateStr, setDateStr] = useState(todayIso);
  const [note, setNote] = useState("");
  const [showMore, setShowMore] = useState(false);

  // F15: Live announcement inside the open dialog so inert backdrop never blocks it.
  const [dialogAnnouncement, setDialogAnnouncement] = useState("");
  // Milestone 4: Second-tap confirmation when entry makes safe-to-spend negative.
  const [overspendConfirmed, setOverspendConfirmed] = useState(false);

  const [entryId] = useState<string>(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [accRes, catRes, txRes, rateRes, planRes] = await Promise.all([
          fetch("/api/v1/accounts?view=options"),
          fetch("/api/v1/categories"),
          fetch("/api/v1/transactions?limit=1"),
          fetch("/api/v1/rates"),
          fetch("/api/v1/plan"),
        ]);

        if (cancelled) return;

        if (!accRes.ok || !catRes.ok) {
          setError(tCommon("errorGeneric"));
          setLoading(false);
          return;
        }

        const accData = (await accRes.json()) as {
          accounts: ApiAccountOption[];
          homeCurrency: string;
        };
        const catData = (await catRes.json()) as {
          categories: ApiCategory[];
          quickEntryIds: string[];
        };
        const txData = txRes.ok
          ? ((await txRes.json()) as { lastUsedAccountId: string | null })
          : { lastUsedAccountId: null };
        const rateData = rateRes.ok
          ? ((await rateRes.json()) as { rates: ApiRate[] })
          : { rates: [] };
        const planData = planRes.ok
          ? ((await planRes.json()) as ApiPlanSummary)
          : null;

        if (cancelled) return;

        setAccounts(accData.accounts);
        setHomeCurrency(accData.homeCurrency);
        setCategories(catData.categories);
        setQuickEntryIds(catData.quickEntryIds);
        setRates(rateData.rates);
        if (planData) {
          setSafeToSpendMinor(planData.safeToSpendMinor);
          setServerToday(planData.todayIso);
          setDateStr(planData.todayIso);
        }

        const defaultAcc =
          accData.accounts.find((a) => a.id === txData.lastUsedAccountId)?.id ??
          accData.accounts[0]?.id ??
          "";
        setAccountId(defaultAcc);
        const secondAcc =
          accData.accounts.find((a) => a.id !== defaultAcc)?.id ?? "";
        setDestinationAccountId(secondAcc);
      } catch {
        if (!cancelled) {
          setError(tCommon("errorGeneric"));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [tCommon]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === accountId) ?? accounts[0] ?? null,
    [accounts, accountId],
  );
  const destAccount = useMemo(
    () => accounts.find((a) => a.id === destinationAccountId) ?? null,
    [accounts, destinationAccountId],
  );
  const currency = activeAccount?.currency ?? homeCurrency;
  const maxDecimals = useMemo(
    () => getCurrencyFractionDigits(currency),
    [currency],
  );

  const isCrossCurrencyTransfer =
    type === "transfer" &&
    activeAccount !== null &&
    destAccount !== null &&
    activeAccount.currency !== destAccount.currency;

  // F10: Shared domain rational rate resolver for cross-currency transfers.
  const resolvedTransferRate = useMemo(() => {
    if (!isCrossCurrencyTransfer || !activeAccount || !destAccount) {
      return null;
    }
    return resolveCurrencyPairRate({
      fromCurrency: activeAccount.currency,
      toCurrency: destAccount.currency,
      homeCurrency,
      fromAccount: activeAccount,
      toAccount: destAccount,
      dailyRates: rates,
    });
  }, [isCrossCurrencyTransfer, activeAccount, destAccount, rates, homeCurrency]);

  const displayedRate = rateInput ?? resolvedTransferRate?.decimalRate ?? "";

  const parsedAmountMinor = useMemo(() => {
    if (!amountInput) return 0;
    return parseDecimalToMinorUnits(amountInput, currency) ?? 0;
  }, [amountInput, currency]);

  // Compute remaining safe-to-spend after this entry (in home currency).
  const remainingAfterEntry = useMemo(() => {
    if (safeToSpendMinor === null || !activeAccount || parsedAmountMinor <= 0) {
      return null;
    }

    const toHomeMinor = (amt: number, acc: ApiAccountOption): number | null => {
      if (acc.currency === homeCurrency) return amt;
      const r = resolveCurrencyPairRate({
        fromCurrency: acc.currency,
        toCurrency: homeCurrency,
        homeCurrency,
        fromAccount: acc,
        dailyRates: rates,
      });
      if (!r) return null;
      try {
        return convertMinorUnitsRational(amt, acc.currency, homeCurrency, r.rate);
      } catch {
        return null;
      }
    };

    const deltaHome = toHomeMinor(parsedAmountMinor, activeAccount);
    if (deltaHome === null) return null;

    if (type === "expense") {
      // Expense reduces spendable cash (if spendable) or increases credit owed (if credit).
      if (activeAccount.includeInSpendable || activeAccount.type === "credit") {
        return safeToSpendMinor - deltaHome;
      }
      return safeToSpendMinor;
    }

    if (type === "income") {
      if (activeAccount.includeInSpendable || activeAccount.type === "credit") {
        return safeToSpendMinor + deltaHome;
      }
      return safeToSpendMinor;
    }

    // Transfer: moving from spendable -> non-spendable reduces safe-to-spend
    // (paying a credit card is neutral because cash -X and card debt -X cancel out).
    if (type === "transfer" && destAccount) {
      const fromSpendable = Boolean(activeAccount.includeInSpendable);
      const toSpendable = Boolean(destAccount.includeInSpendable);
      const toCredit = destAccount.type === "credit";
      if (fromSpendable && !toSpendable && !toCredit) {
        return safeToSpendMinor - deltaHome;
      }
      if (!fromSpendable && toSpendable) {
        return safeToSpendMinor + deltaHome;
      }
    }

    return safeToSpendMinor;
  }, [
    safeToSpendMinor,
    activeAccount,
    destAccount,
    parsedAmountMinor,
    type,
    homeCurrency,
    rates,
  ]);

  const wouldOverspend =
    remainingAfterEntry !== null &&
    remainingAfterEntry < 0 &&
    (type === "expense" ||
      (type === "transfer" &&
        Boolean(activeAccount?.includeInSpendable) &&
        !destAccount?.includeInSpendable &&
        destAccount?.type !== "credit"));

  const topCategories = useMemo(() => {
    const map = new Map(categories.map((c) => [c.id, c]));
    return quickEntryIds
      .map((id) => map.get(id))
      .filter((c): c is ApiCategory => Boolean(c));
  }, [categories, quickEntryIds]);

  const filteredCategories = useMemo(() => {
    if (type === "income") {
      return categories.filter((c) => c.kind === "income");
    }
    return categories.filter((c) => c.kind === "expense" && !c.isSystem);
  }, [categories, type]);

  const recomputeReceivedFromAmountAndRate = useCallback(
    (sentMinor: number, rateStr: string) => {
      if (!isCrossCurrencyTransfer || !destAccount) return;
      if (sentMinor <= 0) {
        setReceivedInput("");
        return;
      }
      const trimmed = rateStr.trim();
      if (rateInput === null && resolvedTransferRate) {
        try {
          const destMinor = convertMinorUnitsRational(
            sentMinor,
            currency,
            destAccount.currency,
            resolvedTransferRate.rate,
          );
          const destDigits = getCurrencyFractionDigits(destAccount.currency);
          setReceivedInput(minorUnitsToDecimalString(destMinor, destDigits));
          return;
        } catch {
          // ignore
        }
      }
      if (isValidPositiveDecimal(trimmed, { maxValue: MAX_RATE_VALUE })) {
        try {
          const destMinor = convertMinorUnits(
            sentMinor,
            currency,
            destAccount.currency,
            trimmed,
          );
          const destDigits = getCurrencyFractionDigits(destAccount.currency);
          setReceivedInput(minorUnitsToDecimalString(destMinor, destDigits));
        } catch {
          // Ignore intermediate overflow
        }
      }
    },
    [
      isCrossCurrencyTransfer,
      destAccount,
      currency,
      rateInput,
      resolvedTransferRate,
    ],
  );

  const handleKeypadPress = useCallback(
    (key: (typeof KEYPAD_KEYS)[number]) => {
      setError(null);
      setOverspendConfirmed(false);
      setAmountInput((prev) => {
        let next = prev;
        if (key === "back") {
          next = prev.slice(0, -1);
        } else if (key === ".") {
          if (maxDecimals === 0 || prev.includes(".")) return prev;
          next = prev === "" ? "0." : `${prev}.`;
        } else {
          const dotIdx = prev.indexOf(".");
          if (dotIdx !== -1 && prev.length - dotIdx - 1 >= maxDecimals) {
            return prev;
          }
          if (prev.length >= 12) return prev;
          next = prev === "0" ? key : `${prev}${key}`;
        }

        const nextMinor = next
          ? (parseDecimalToMinorUnits(next, currency) ?? 0)
          : 0;

        if (isCrossCurrencyTransfer && displayedRate.trim()) {
          recomputeReceivedFromAmountAndRate(nextMinor, displayedRate);
        }

        setDialogAnnouncement(
          hideAmounts
            ? tAmount("hiddenLabel")
            : formatMoney(nextMinor, currency, locale),
        );

        return next;
      });
    },
    [
      maxDecimals,
      currency,
      isCrossCurrencyTransfer,
      displayedRate,
      recomputeReceivedFromAmountAndRate,
      hideAmounts,
      tAmount,
      locale,
    ],
  );

  const handleSourceAccountChange = (nextAccountId: string) => {
    setAccountId(nextAccountId);
    setOverspendConfirmed(false);
    if (nextAccountId === destinationAccountId) {
      const nextDest = accounts.find((a) => a.id !== nextAccountId)?.id ?? "";
      setDestinationAccountId(nextDest);
    }
    setRateInput(null);
    setReceivedInput("");
  };

  const handleRateChange = (nextRate: string) => {
    setRateInput(nextRate);
    recomputeReceivedFromAmountAndRate(parsedAmountMinor, nextRate);
  };

  const handleReceivedChange = (nextReceived: string) => {
    setReceivedInput(nextReceived);
    if (!destAccount || parsedAmountMinor <= 0) return;
    const destMinor = parseDecimalToMinorUnits(
      nextReceived,
      destAccount.currency,
    );
    if (destMinor && destMinor > 0) {
      try {
        setRateInput(
          computeImpliedRate(
            parsedAmountMinor,
            currency,
            destMinor,
            destAccount.currency,
          ),
        );
      } catch {
        // Ignore intermediate typing errors
      }
    }
  };

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!activeAccount) {
      setError(t("noAccountsError"));
      return;
    }

    const amountMinor = parseDecimalToMinorUnits(amountInput, currency);
    if (!amountMinor || amountMinor <= 0) {
      setError(t("validationAmount"));
      return;
    }

    if (type === "transfer") {
      if (!destAccount || destAccount.id === activeAccount.id) {
        setError(t("validationTransferAccounts"));
        return;
      }
    }

    // Require second tap if this entry makes safe-to-spend negative.
    if (wouldOverspend && !overspendConfirmed) {
      setOverspendConfirmed(true);
      return;
    }

    let destinationAmountMinor: number | null = null;

    if (isCrossCurrencyTransfer && destAccount) {
      const parsedReceived = receivedInput.trim()
        ? parseDecimalToMinorUnits(receivedInput, destAccount.currency)
        : null;
      const trimmedRate = displayedRate.trim();

      if (parsedReceived && parsedReceived > 0) {
        destinationAmountMinor = parsedReceived;
      } else if (rateInput === null && resolvedTransferRate) {
        destinationAmountMinor = convertMinorUnitsRational(
          amountMinor,
          currency,
          destAccount.currency,
          resolvedTransferRate.rate,
        );
      } else if (
        isValidPositiveDecimal(trimmedRate, { maxValue: MAX_RATE_VALUE })
      ) {
        destinationAmountMinor = convertMinorUnits(
          amountMinor,
          currency,
          destAccount.currency,
          trimmedRate,
        );
      } else {
        setError(t("validationCrossCurrency"));
        return;
      }
    }

    setSubmitting(true);
    try {
      // F5: Send only local calendar date `occurredOn`; server sets ordering instant.
      const response = await fetch("/api/v1/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: entryId,
          accountId: activeAccount.id,
          type,
          amountMinor,
          categoryId:
            type === "transfer" ? null : selectedCategoryId || null,
          occurredOn: dateStr,
          note: note.trim() || null,
          destinationAccountId: type === "transfer" ? destAccount?.id : null,
          destinationAmountMinor,
        }),
      });

      if (!response.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }

      onAnnounce(t("savedStatus"));
      notifyDataChanged();
      router.refresh();
      onClose();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {tCommon("loading")}
      </p>
    );
  }

  if (accounts.length === 0) {
    return (
      <div className="space-y-4 py-4 text-center">
        <p className="text-sm text-muted-foreground">{t("noAccountsError")}</p>
        <Button
          type="button"
          onClick={() => {
            onClose();
            router.push("/more/accounts");
          }}
        >
          {t("accountLabel")}
        </Button>
      </div>
    );
  }

  const remainingFormatted =
    remainingAfterEntry !== null
      ? hideAmounts
        ? tAmount("hiddenLabel")
        : formatMoney(remainingAfterEntry, homeCurrency, locale)
      : null;

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {/* F15: Live announcement inside the open dialog */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {dialogAnnouncement}
      </div>

      {/* Amount readout */}
      <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-center">
        <div className="text-3xl font-semibold tracking-tight">
          <Amount minorUnits={parsedAmountMinor} currency={currency} />
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {activeAccount?.name} · {dateStr}
        </p>
      </div>

      {/* Numeric keypad */}
      <div
        role="group"
        aria-label={t("keypadLabel")}
        className="grid grid-cols-3 gap-2"
      >
        {KEYPAD_KEYS.map((key) => (
          <Button
            key={key}
            type="button"
            variant="secondary"
            className="min-h-12 text-lg font-medium tabular-nums"
            onClick={() => handleKeypadPress(key)}
            aria-label={key === "back" ? t("backspace") : key}
          >
            {key === "back" ? (
              <Delete className="size-5" aria-hidden="true" />
            ) : (
              key
            )}
          </Button>
        ))}
      </div>

      {/* Six ranked expense categories (visible by default for 2-tap capture) */}
      {type === "expense" && !showMore ? (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-muted-foreground">
            {t("categoriesLabel")}
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {topCategories.map((cat) => {
              const selected = selectedCategoryId === cat.id;
              return (
                <Button
                  key={cat.id}
                  type="button"
                  variant={selected ? "default" : "outline"}
                  size="sm"
                  aria-pressed={selected}
                  className="min-h-11 justify-start truncate px-3"
                  onClick={() =>
                    setSelectedCategoryId((prev) =>
                      prev === cat.id ? "" : cat.id,
                    )
                  }
                >
                  <span className="truncate">{cat.name}</span>
                </Button>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      {/* More toggle */}
      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={showMore}
          aria-controls={morePanelId}
          onClick={() => setShowMore((prev) => !prev)}
          className="gap-1.5 text-muted-foreground"
        >
          {showMore ? (
            <ChevronUp className="size-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-4" aria-hidden="true" />
          )}
          <span>{showMore ? t("lessOptions") : t("moreOptions")}</span>
        </Button>
      </div>

      {/* Expanded "More" options */}
      {showMore ? (
        <div
          id={morePanelId}
          className="space-y-4 rounded-xl border border-border bg-muted/20 p-4"
        >
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-muted-foreground">
              {t("typeLabel")}
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {(["expense", "income", "transfer"] as const).map((item) => (
                <Button
                  key={item}
                  type="button"
                  size="sm"
                  variant={type === item ? "default" : "outline"}
                  aria-pressed={type === item}
                  onClick={() => {
                    setType(item);
                    setSelectedCategoryId("");
                    setOverspendConfirmed(false);
                    setError(null);
                  }}
                >
                  {t(item)}
                </Button>
              ))}
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <label
              htmlFor={accountSelectId}
              className="block text-sm font-medium"
            >
              {type === "transfer" ? t("fromAccountLabel") : t("accountLabel")}
            </label>
            <select
              id={accountSelectId}
              value={accountId}
              onChange={(e) => handleSourceAccountChange(e.target.value)}
              className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          {type === "transfer" ? (
            <div className="space-y-1.5">
              <label
                htmlFor={toAccountSelectId}
                className="block text-sm font-medium"
              >
                {t("toAccountLabel")}
              </label>
              <select
                id={toAccountSelectId}
                value={destinationAccountId}
                onChange={(e) => {
                  setDestinationAccountId(e.target.value);
                  setRateInput(null);
                  setReceivedInput("");
                  setOverspendConfirmed(false);
                }}
                className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {accounts
                  .filter((a) => a.id !== accountId)
                  .map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </option>
                  ))}
              </select>
            </div>
          ) : null}

          {isCrossCurrencyTransfer && destAccount ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor={receivedInputId}
                  className="block text-sm font-medium"
                >
                  {t("receivedAmountLabel", {
                    currency: destAccount.currency,
                  })}
                </label>
                <AmountInput
                  id={receivedInputId}
                  value={receivedInput}
                  onChange={(e) => handleReceivedChange(e.target.value)}
                  placeholder="0.00"
                  className="min-h-11 text-base"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor={rateInputId}
                  className="block text-sm font-medium"
                >
                  {t("impliedRateLabel", {
                    from: currency,
                    to: destAccount.currency,
                  })}
                </label>
                <Input
                  id={rateInputId}
                  type="text"
                  inputMode="decimal"
                  value={displayedRate}
                  onChange={(e) => handleRateChange(e.target.value)}
                  placeholder="1.0"
                  className="min-h-11 text-base"
                />
              </div>
            </div>
          ) : null}

          {type !== "transfer" ? (
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">
                {t("allCategoriesLabel")}
              </legend>
              <div className="flex flex-wrap gap-2">
                {filteredCategories.map((cat) => {
                  const selected = selectedCategoryId === cat.id;
                  return (
                    <Button
                      key={cat.id}
                      type="button"
                      size="sm"
                      variant={selected ? "default" : "outline"}
                      aria-pressed={selected}
                      onClick={() =>
                        setSelectedCategoryId((prev) =>
                          prev === cat.id ? "" : cat.id,
                        )
                      }
                    >
                      {cat.name}
                    </Button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={dateInputId} className="block text-sm font-medium">
              {t("dateLabel")}
            </label>
            <Input
              id={dateInputId}
              type="date"
              max={serverToday}
              value={dateStr}
              onChange={(e) => setDateStr(e.target.value)}
              className="min-h-11 text-base"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={noteInputId} className="block text-sm font-medium">
              {t("noteLabel")}
            </label>
            <Input
              id={noteInputId}
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("notePlaceholder")}
              maxLength={500}
              enterKeyHint="done"
              className="min-h-11 text-base"
            />
          </div>
        </div>
      ) : null}

      {/* Milestone 4: Inline overspend warning requiring a second tap */}
      {wouldOverspend && overspendConfirmed && remainingAfterEntry !== null ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {t("overspendWarning", {
            shortfall: hideAmounts
              ? tAmount("hiddenLabel")
              : formatMoney(-remainingAfterEntry, homeCurrency, locale),
          })}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Button
        type="submit"
        size="lg"
        variant={wouldOverspend && overspendConfirmed ? "destructive" : "default"}
        className="min-h-12 w-full text-base"
        disabled={submitting}
      >
        {submitting
          ? t("saving")
          : wouldOverspend && overspendConfirmed
            ? t("saveAnyway")
            : remainingFormatted !== null
              ? t("saveWithRemaining", { amount: remainingFormatted })
              : t("save")}
      </Button>
    </form>
  );
}
