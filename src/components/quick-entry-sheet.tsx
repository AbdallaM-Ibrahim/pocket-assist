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
import { useOfflineQueue } from "@/components/offline-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { DEFAULT_TIMEZONE, getTodayInTimeZone } from "@/domain/dates";
import {
  computeImpliedRate,
  convertMinorUnits,
  convertMinorUnitsRational,
  isValidPositiveDecimal,
  MAX_RATE_VALUE,
  resolveCurrencyPairRate,
} from "@/domain/exchange";
import {
  exceedsMaxAmount,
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
  ApiTransactionPreview,
} from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";
import {
  createFreshEntryId,
  prepareDraftForSave,
  resolveRestorableDraft,
} from "@/domain/quick-entry-draft";
import {
  EXPECTED_USER_ID_HEADER,
  listOfflineEntriesForUser,
  loadQuickEntryCache,
  saveQuickEntryCache,
} from "@/lib/offline-store";
import {
  clearQuickEntryDraft,
  loadQuickEntryDraft,
  saveQuickEntryDraft,
} from "@/lib/quick-entry-draft";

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
  const { userId, isOnline, verifySessionUser, enqueueEntry, triggerReplay } =
    useOfflineQueue();
  const t = useTranslations("quickEntry");
  const tOffline = useTranslations("offline");
  const tCommon = useTranslations("common");
  const tAmount = useTranslations("amount");

  const morePanelId = useId();
  const topAccountSelectId = useId();
  const accountSelectId = useId();
  const toAccountSelectId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const noteInputId = useId();
  const receivedInputId = useId();
  const rateInputId = useId();

  const [loading, setLoading] = useState(true);
  const [usingOfflineCache, setUsingOfflineCache] = useState(false);
  const [cachedSafeToSpendMinor, setCachedSafeToSpendMinor] = useState<
    number | null
  >(null);
  const [accounts, setAccounts] = useState<ApiAccountOption[]>([]);
  const [categories, setCategories] = useState<ApiCategory[]>([]);
  const [quickEntryIds, setQuickEntryIds] = useState<string[]>([]);
  const [rates, setRates] = useState<ApiRate[]>([]);
  const [homeCurrency, setHomeCurrency] = useState("EGP");
  const [previewState, setPreviewState] = useState<{
    key: string;
    data: ApiTransactionPreview;
  } | null>(null);
  const [previewFailedKey, setPreviewFailedKey] = useState<string | null>(null);
  const [checkingPreview, setCheckingPreview] = useState(false);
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

  const [defaultAccountId, setDefaultAccountId] = useState<string>("");
  const [draftRestored, setDraftRestored] = useState(false);
  const [amountLimitHit, setAmountLimitHit] = useState(false);
  const [dateTouched, setDateTouched] = useState(false);

  const [entryId, setEntryId] = useState<string>(() =>
    createFreshEntryId(() => crypto.randomUUID()),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyDraftIfPresent = useCallback(
    (
      availableAccounts: ApiAccountOption[],
      availableCategories: ApiCategory[],
      fallbackAccountId: string,
      today: string,
      queuedEntryIds: ReadonlySet<string>,
    ) => {
      const decision = resolveRestorableDraft({
        draft: loadQuickEntryDraft(userId),
        queuedEntryIds,
        todayIso: today,
      });
      if (decision.status === "discard_queued") {
        clearQuickEntryDraft(userId);
        return;
      }
      if (decision.status !== "restore") return;

      const { draft, entryId: restoredId } = decision;
      setEntryId(restoredId);
      setType(draft.type);
      setAmountInput(draft.amountInput);
      const validAccId =
        availableAccounts.find((a) => a.id === draft.accountId)?.id ??
        fallbackAccountId;
      setAccountId(validAccId);
      const secondAcc =
        availableAccounts.find((a) => a.id !== validAccId)?.id ?? "";
      setDestinationAccountId(secondAcc);
      if (
        draft.selectedCategoryId &&
        availableCategories.some((c) => c.id === draft.selectedCategoryId)
      ) {
        setSelectedCategoryId(draft.selectedCategoryId);
      }
      if (draft.dateStr) {
        setDateStr(draft.dateStr);
      }
      setNote(draft.note);
      if (
        draft.type !== "expense" ||
        draft.note.trim().length > 0 ||
        (draft.dateStr.length > 0 && draft.dateStr !== today)
      ) {
        setShowMore(true);
      }
      setDraftRestored(true);
    },
    [userId],
  );

  useEffect(() => {
    let cancelled = false;

    async function loadFromCache(): Promise<boolean> {
      const [cached, queuedEntries] = await Promise.all([
        loadQuickEntryCache(userId),
        listOfflineEntriesForUser(userId),
      ]);
      if (cancelled || !cached || cached.accounts.length === 0) {
        return false;
      }
      // O5: Derive today and max date on the device from cached timezone, never stale SSR date.
      const deviceToday = getTodayInTimeZone(
        cached.timezone || DEFAULT_TIMEZONE,
      );
      setUsingOfflineCache(true);
      setAccounts(cached.accounts);
      setHomeCurrency(cached.homeCurrency);
      setCategories(cached.categories);
      setQuickEntryIds(cached.quickEntryIds);
      setRates([]);
      setCachedSafeToSpendMinor(
        cached.incomplete ? null : cached.safeToSpendMinor,
      );
      setServerToday(deviceToday);
      setDateStr(deviceToday);

      const defaultAcc =
        cached.accounts.find((a) => a.id === cached.lastUsedAccountId)?.id ??
        cached.accounts[0]?.id ??
        "";
      setDefaultAccountId(defaultAcc);
      setAccountId(defaultAcc);
      const secondAcc =
        cached.accounts.find((a) => a.id !== defaultAcc)?.id ?? "";
      setDestinationAccountId(secondAcc);
      applyDraftIfPresent(
        cached.accounts,
        cached.categories,
        defaultAcc,
        deviceToday,
        new Set(queuedEntries.map((e) => e.id)),
      );
      return true;
    }

    async function load() {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const ok = await loadFromCache();
        if (!cancelled) {
          if (!ok) setError(tOffline("noCachedData"));
          setLoading(false);
        }
        return;
      }

      // O1: Verify session user with server before reading/writing cache.
      const sessionStatus = await verifySessionUser();
      if (cancelled || sessionStatus === "mismatch") {
        return;
      }
      if (sessionStatus === "offline") {
        const ok = await loadFromCache();
        if (!cancelled) {
          if (!ok) setError(tOffline("noCachedData"));
          setLoading(false);
        }
        return;
      }

      try {
        const [meRes, accRes, catRes, txRes, rateRes, planRes, queuedEntries] =
          await Promise.all([
            fetch("/api/v1/me"),
            fetch("/api/v1/accounts?view=options"),
            fetch("/api/v1/categories"),
            fetch("/api/v1/transactions?limit=1"),
            fetch("/api/v1/rates"),
            fetch("/api/v1/plan"),
            listOfflineEntriesForUser(userId),
          ]);

        if (cancelled) return;

        if (!accRes.ok || !catRes.ok) {
          const ok = await loadFromCache();
          if (!cancelled && !ok) {
            setError(tCommon("errorGeneric"));
          }
          setLoading(false);
          return;
        }

        const meData = meRes.ok
          ? ((await meRes.json()) as {
              user: { id: string; email: string; name: string };
              settings: { effectiveTimezone: string };
            })
          : null;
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

        setUsingOfflineCache(false);
        setAccounts(accData.accounts);
        setHomeCurrency(accData.homeCurrency);
        setCategories(catData.categories);
        setQuickEntryIds(catData.quickEntryIds);
        setRates(rateData.rates);
        if (planData) {
          setServerToday(planData.todayIso);
          setDateStr(planData.todayIso);
          setCachedSafeToSpendMinor(
            planData.incomplete ? null : planData.safeToSpendMinor,
          );
        }

        const defaultAcc =
          accData.accounts.find((a) => a.id === txData.lastUsedAccountId)?.id ??
          accData.accounts[0]?.id ??
          "";
        setDefaultAccountId(defaultAcc);
        setAccountId(defaultAcc);
        const secondAcc =
          accData.accounts.find((a) => a.id !== defaultAcc)?.id ?? "";
        setDestinationAccountId(secondAcc);
        applyDraftIfPresent(
          accData.accounts,
          catData.categories,
          defaultAcc,
          planData?.todayIso ?? todayIso,
          new Set(queuedEntries.map((e) => e.id)),
        );

        // Cache last known options + safe-to-spend for offline quick entry (verified owner only).
        if (!meData || meData.user.id === userId) {
          const nowIso = new Date().toISOString();
          void saveQuickEntryCache({
            userId,
            userEmail: meData?.user.email ?? "",
            userName: meData?.user.name ?? "",
            timezone: meData?.settings.effectiveTimezone ?? DEFAULT_TIMEZONE,
            updatedAt: nowIso,
            homeCurrency: accData.homeCurrency,
            accounts: accData.accounts,
            categories: catData.categories,
            quickEntryIds: catData.quickEntryIds,
            lastUsedAccountId: txData.lastUsedAccountId,
            safeToSpendMinor: planData?.safeToSpendMinor ?? null,
            safeToSpendUpdatedAt: planData ? nowIso : null,
            incomplete: planData?.incomplete ?? true,
          });
        }
      } catch {
        const ok = await loadFromCache();
        if (!cancelled && !ok) {
          setError(tOffline("noCachedData"));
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
  }, [applyDraftIfPresent, tCommon, tOffline, todayIso, userId, verifySessionUser]);

  // Persist one unsaved expense/income draft per user in sessionStorage.
  // Transfers are never saved to the draft.
  useEffect(() => {
    if (loading || !userId) return;
    const draft = prepareDraftForSave({
      id: entryId,
      type,
      amountInput,
      accountId,
      selectedCategoryId,
      dateStr,
      note,
      todayIso: serverToday,
    });
    if (draft) {
      saveQuickEntryDraft(userId, draft);
    } else {
      clearQuickEntryDraft(userId);
    }
  }, [
    loading,
    userId,
    entryId,
    type,
    amountInput,
    accountId,
    selectedCategoryId,
    dateStr,
    serverToday,
    note,
  ]);

  const handleClearDraft = useCallback(() => {
    clearQuickEntryDraft(userId);
    setEntryId(createFreshEntryId(() => crypto.randomUUID()));
    setDraftRestored(false);
    setType("expense");
    setAmountInput("");
    setSelectedCategoryId("");
    setAccountId(defaultAccountId);
    const secondAcc =
      accounts.find((a) => a.id !== defaultAccountId)?.id ?? "";
    setDestinationAccountId(secondAcc);
    setReceivedInput("");
    setRateInput(null);
    setDateStr(serverToday);
    setNote("");
    setAmountLimitHit(false);
    setDateTouched(false);
    setOverspendConfirmed(false);
    setError(null);
  }, [userId, defaultAccountId, accounts, serverToday]);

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

  // Compute resolved destinationAmountMinor for cross-currency transfers (used by preview + submit).
  const resolvedDestinationAmountMinor = useMemo((): number | null => {
    if (!isCrossCurrencyTransfer || !destAccount || parsedAmountMinor <= 0) {
      return null;
    }
    const parsedReceived = receivedInput.trim()
      ? parseDecimalToMinorUnits(receivedInput, destAccount.currency)
      : null;
    if (parsedReceived && parsedReceived > 0) {
      return parsedReceived;
    }
    if (rateInput === null && resolvedTransferRate) {
      try {
        return convertMinorUnitsRational(
          parsedAmountMinor,
          currency,
          destAccount.currency,
          resolvedTransferRate.rate,
        );
      } catch {
        return null;
      }
    }
    const trimmedRate = displayedRate.trim();
    if (isValidPositiveDecimal(trimmedRate, { maxValue: MAX_RATE_VALUE })) {
      try {
        return convertMinorUnits(
          parsedAmountMinor,
          currency,
          destAccount.currency,
          trimmedRate,
        );
      } catch {
        return null;
      }
    }
    return null;
  }, [
    isCrossCurrencyTransfer,
    destAccount,
    parsedAmountMinor,
    receivedInput,
    rateInput,
    resolvedTransferRate,
    currency,
    displayedRate,
  ]);

  const isFutureDate = Boolean(dateStr && dateStr > serverToday);
  const isInvalidDate = !dateStr || isFutureDate;

  const previewRequest = useMemo(() => {
    if (
      loading ||
      !isOnline ||
      usingOfflineCache ||
      !activeAccount ||
      parsedAmountMinor <= 0 ||
      isInvalidDate
    ) {
      return null;
    }
    if (type === "transfer") {
      if (!destAccount || destAccount.id === activeAccount.id) {
        return null;
      }
      if (isCrossCurrencyTransfer && !resolvedDestinationAmountMinor) {
        return null;
      }
    }
    const body = {
      accountId: activeAccount.id,
      type,
      amountMinor: parsedAmountMinor,
      occurredOn: dateStr,
      destinationAccountId: type === "transfer" ? destAccount?.id : null,
      destinationAmountMinor:
        type === "transfer" && isCrossCurrencyTransfer
          ? resolvedDestinationAmountMinor
          : null,
    };
    return { key: JSON.stringify(body), body };
  }, [
    loading,
    isOnline,
    usingOfflineCache,
    activeAccount,
    destAccount,
    type,
    parsedAmountMinor,
    dateStr,
    isInvalidDate,
    isCrossCurrencyTransfer,
    resolvedDestinationAmountMinor,
  ]);

  // O8: Debounced, cancellable server preview for expense, income, and transfer.
  useEffect(() => {
    if (!previewRequest) {
      return;
    }

    const { key, body } = previewRequest;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/v1/transactions/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify(body),
        });
        if (controller.signal.aborted) {
          return;
        }
        if (!res.ok) {
          // Ignore superseded responses; mark other failures so user sees notice.
          const errBody = (await res.json().catch(() => null)) as {
            code?: string;
          } | null;
          if (errBody?.code !== "PREVIEW_SUPERSEDED" && !controller.signal.aborted) {
            setPreviewFailedKey(key);
          }
          return;
        }
        const data = (await res.json()) as ApiTransactionPreview;
        if (!controller.signal.aborted) {
          setPreviewFailedKey(null);
          setPreviewState({ key, data });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setPreviewFailedKey(key);
        }
      }
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [previewRequest]);

  const preview =
    previewRequest && previewState && previewState.key === previewRequest.key
      ? previewState.data
      : null;

  const previewFailed =
    previewRequest !== null && previewFailedKey === previewRequest.key;

  const remainingAfterEntry =
    preview && !preview.incomplete ? preview.safeToSpendAfterMinor : null;

  // N3 + O8: Show two-tap overspend warning whenever returned safe-to-spend is negative
  // and strictly lower than the current safe-to-spend (expense or transfer).
  const wouldOverspend =
    (type === "expense" || type === "transfer") &&
    preview !== null &&
    !preview.incomplete &&
    preview.safeToSpendAfterMinor < 0 &&
    preview.safeToSpendAfterMinor < preview.currentSafeToSpendMinor;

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
          setAmountLimitHit(false);
          next = prev.slice(0, -1);
        } else if (key === ".") {
          if (maxDecimals === 0 || prev.includes(".")) return prev;
          setAmountLimitHit(false);
          next = prev === "" ? "0." : `${prev}.`;
        } else {
          const dotIdx = prev.indexOf(".");
          if (dotIdx !== -1 && prev.length - dotIdx - 1 >= maxDecimals) {
            return prev;
          }
          next = prev === "0" ? key : `${prev}${key}`;
          if (exceedsMaxAmount(next, currency)) {
            setAmountLimitHit(true);
            return prev;
          }
          setAmountLimitHit(false);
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
    const nextSource = accounts.find((a) => a.id === nextAccountId) ?? null;
    let nextDest = destAccount;
    if (nextAccountId === destinationAccountId) {
      nextDest = accounts.find((a) => a.id !== nextAccountId) ?? null;
      setDestinationAccountId(nextDest?.id ?? "");
    }
    setRateInput(null);
    // U1: Reset received amount and rate using the NEW source account.
    if (
      type === "transfer" &&
      nextSource &&
      nextDest &&
      nextSource.currency !== nextDest.currency &&
      amountInput
    ) {
      const nextMinor = parseDecimalToMinorUnits(
        amountInput,
        nextSource.currency,
      );
      const nextRate = resolveCurrencyPairRate({
        fromCurrency: nextSource.currency,
        toCurrency: nextDest.currency,
        homeCurrency,
        fromAccount: nextSource,
        toAccount: nextDest,
        dailyRates: rates,
      });
      if (nextMinor && nextMinor > 0 && nextRate) {
        try {
          const destMinor = convertMinorUnitsRational(
            nextMinor,
            nextSource.currency,
            nextDest.currency,
            nextRate.rate,
          );
          setReceivedInput(
            minorUnitsToDecimalString(
              destMinor,
              getCurrencyFractionDigits(nextDest.currency),
            ),
          );
          return;
        } catch {
          // fall through to clear
        }
      }
    }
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

    if (isFutureDate) {
      setDateTouched(true);
      setShowMore(true);
      requestAnimationFrame(() => {
        document.getElementById(dateInputId)?.focus();
      });
      return;
    }

    if (exceedsMaxAmount(amountInput, currency)) {
      setAmountLimitHit(true);
      return;
    }

    const amountMinor = parseDecimalToMinorUnits(amountInput, currency);
    if (!amountMinor || amountMinor <= 0) {
      setError(t("validationAmount"));
      return;
    }

    if (type === "transfer") {
      if (!isOnline || usingOfflineCache) {
        setError(tOffline("transferNeedsConnection"));
        return;
      }
      if (!destAccount || destAccount.id === activeAccount.id) {
        setError(t("validationTransferAccounts"));
        return;
      }
    }

    // O8: On first Save of an online expense or transfer, wait for the matching preview
    // if it has not yet completed for the current input.
    if (
      (type === "expense" || type === "transfer") &&
      isOnline &&
      !usingOfflineCache &&
      previewRequest &&
      !preview &&
      !previewFailed &&
      !overspendConfirmed
    ) {
      setCheckingPreview(true);
      try {
        const previewRes = await fetch("/api/v1/transactions/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(previewRequest.body),
        });
        if (previewRes.ok) {
          const data = (await previewRes.json()) as ApiTransactionPreview;
          setPreviewFailedKey(null);
          setPreviewState({ key: previewRequest.key, data });
          if (
            !data.incomplete &&
            data.safeToSpendAfterMinor < 0 &&
            data.safeToSpendAfterMinor < data.currentSafeToSpendMinor
          ) {
            setOverspendConfirmed(true);
            return;
          }
          if (data.incomplete) {
            // Show incomplete notice and allow saving on next tap.
            return;
          }
        } else {
          setPreviewFailedKey(previewRequest.key);
          // Show failed notice and allow saving on next tap.
          return;
        }
      } catch {
        setPreviewFailedKey(previewRequest.key);
        return;
      } finally {
        setCheckingPreview(false);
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
    const saveOffline = async () => {
      if (type === "transfer") {
        setError(tOffline("transferNeedsConnection"));
        return;
      }
      await enqueueEntry({
        id: entryId,
        userId,
        accountId: activeAccount.id,
        type,
        amountMinor,
        currency,
        categoryId: selectedCategoryId || null,
        occurredOn: dateStr,
        note: note.trim() || null,
        createdAt: new Date().toISOString(),
        status: "pending",
        lastError: null,
        lastStatus: null,
      });
      clearQuickEntryDraft(userId);
      onAnnounce(tOffline("savedLocallyStatus"));
      onClose();
    };

    try {
      if (
        type !== "transfer" &&
        (!isOnline || (typeof navigator !== "undefined" && !navigator.onLine))
      ) {
        await saveOffline();
        return;
      }

      // F5 + O1: Send only local calendar date `occurredOn` and expected user id header.
      const response = await fetch("/api/v1/transactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [EXPECTED_USER_ID_HEADER]: userId,
        },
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
        const errBody = (await response.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (
          response.status === 409 &&
          errBody?.code === "SESSION_USER_MISMATCH"
        ) {
          clearQuickEntryDraft(userId);
          window.location.reload();
          return;
        }
        setError(tCommon("errorGeneric"));
        return;
      }

      const resBody = (await response.json().catch(() => null)) as {
        idempotentReplay?: boolean;
      } | null;
      clearQuickEntryDraft(userId);
      onAnnounce(
        resBody?.idempotentReplay || response.status === 200
          ? t("alreadySavedStatus")
          : t("savedStatus"),
      );
      notifyDataChanged();
      void triggerReplay();
      router.refresh();
      onClose();
    } catch {
      if (type !== "transfer") {
        await saveOffline();
        return;
      }
      setError(tOffline("transferNeedsConnection"));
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

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5">
      {/* F15: Live announcement inside the open dialog */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {dialogAnnouncement}
      </div>

      {/* E7: Draft restored banner with Clear button */}
      {draftRestored ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground"
        >
          <span>{t("draftRestored")}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClearDraft}
            className="h-7 px-2 text-xs text-foreground"
          >
            {t("clear")}
          </Button>
        </div>
      ) : null}

      {/* Offline cache notice (never shows a fake preview when offline) */}
      {!isOnline || usingOfflineCache ? (
        <div
          role="status"
          className="space-y-1 rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          <p>{tOffline("usingCachedOptions")}</p>
          {cachedSafeToSpendMinor !== null ? (
            <p className="font-medium text-foreground">
              {tOffline.rich("lastKnownSafeToSpend", {
                amount: () => (
                  <Amount
                    minorUnits={cachedSafeToSpendMinor}
                    currency={homeCurrency}
                  />
                ),
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Amount readout + E6 one-tap account picker */}
      <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-center">
        <div className="text-3xl font-semibold tracking-tight">
          <Amount minorUnits={parsedAmountMinor} currency={currency} />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
          <select
            id={topAccountSelectId}
            aria-label={
              type === "transfer" ? t("fromAccountLabel") : t("accountLabel")
            }
            value={accountId}
            onChange={(e) => handleSourceAccountChange(e.target.value)}
            className="min-h-9 max-w-[14rem] truncate rounded-lg border border-input bg-background px-2.5 py-1 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({acc.currency})
              </option>
            ))}
          </select>
          <span aria-hidden="true">·</span>
          <span>{dateStr}</span>
        </div>
        {amountLimitHit ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {tCommon("amountExceedsLimit")}
          </p>
        ) : null}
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
              {(["expense", "income", "transfer"] as const).map((item) => {
                const disabledOffline =
                  item === "transfer" && (!isOnline || usingOfflineCache);
                return (
                  <Button
                    key={item}
                    type="button"
                    size="sm"
                    variant={type === item ? "default" : "outline"}
                    aria-pressed={type === item}
                    disabled={disabledOffline}
                    onClick={() => {
                      setType(item);
                      setSelectedCategoryId("");
                      setOverspendConfirmed(false);
                      setError(null);
                    }}
                  >
                    {t(item)}
                  </Button>
                );
              })}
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
                  currency={destAccount.currency}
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
              aria-invalid={isFutureDate ? "true" : undefined}
              aria-describedby={isFutureDate ? dateErrorId : undefined}
              onChange={(e) => {
                setDateStr(e.target.value);
                setDateTouched(true);
              }}
              className="min-h-11 text-base"
            />
            {isFutureDate && (dateTouched || showMore) ? (
              <p
                id={dateErrorId}
                role="alert"
                className="text-xs text-destructive"
              >
                {t("validationFutureDate")}
              </p>
            ) : null}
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

      {/* N3 + U2: Inline overspend warning using Amount component */}
      {wouldOverspend && overspendConfirmed && remainingAfterEntry !== null ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {t.rich("overspendWarning", {
            shortfall: () => (
              <Amount
                minorUnits={-remainingAfterEntry}
                currency={homeCurrency}
              />
            ),
          })}
        </div>
      ) : null}

      {/* O8 + E12: Preview failed or incomplete notice (hidden while form is invalid) */}
      {!isInvalidDate && !amountLimitHit && previewFailed ? (
        <p
          role="status"
          className="rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          {t("previewFailedNotice")}
        </p>
      ) : !isInvalidDate && !amountLimitHit && preview && preview.incomplete ? (
        <p
          role="status"
          className="rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          {t("previewIncompleteNotice")}
        </p>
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
        disabled={submitting || checkingPreview}
      >
        {checkingPreview
          ? t("checkingPreview")
          : submitting
            ? t("saving")
            : wouldOverspend && overspendConfirmed
              ? t("saveAnyway")
              : remainingAfterEntry !== null
                ? t.rich("saveWithRemaining", {
                    amount: () => (
                      <Amount
                        minorUnits={remainingAfterEntry}
                        currency={homeCurrency}
                      />
                    ),
                  })
                : t("save")}
      </Button>
    </form>
  );
}
