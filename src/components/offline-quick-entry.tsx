"use client";

import { CloudOff, Delete } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DEFAULT_TIMEZONE, getTodayInTimeZone } from "@/domain/dates";
import {
  exceedsMaxAmount,
  formatMoney,
  getCurrencyFractionDigits,
  MAX_AMOUNT_MINOR,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type { ApiCategory } from "@/lib/api-types";
import {
  listOfflineEntriesForUser,
  loadLastVerifiedUser,
  loadQuickEntryCache,
  putOfflineEntry,
  type QuickEntryOfflineCache,
} from "@/lib/offline-store";
import { cn } from "@/lib/utils";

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

export function OfflineQuickEntry() {
  const locale = useLocale();
  const tApp = useTranslations("app");
  const tHeader = useTranslations("header");
  const tQuick = useTranslations("quickEntry");
  const tOffline = useTranslations("offline");
  const tCommon = useTranslations("common");

  const accountSelectId = useId();
  const dateInputId = useId();
  const noteInputId = useId();

  const [loading, setLoading] = useState(true);
  const [cache, setCache] = useState<QuickEntryOfflineCache | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  const [type, setType] = useState<"expense" | "income">("expense");
  const [amountInput, setAmountInput] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [amountLimitHit, setAmountLimitHit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const lastUser = await loadLastVerifiedUser();
      if (cancelled || !lastUser) {
        if (!cancelled) setLoading(false);
        return;
      }
      const [cached, queued] = await Promise.all([
        loadQuickEntryCache(lastUser.userId),
        listOfflineEntriesForUser(lastUser.userId),
      ]);
      if (cancelled) return;
      if (cached && cached.accounts.length > 0) {
        setCache(cached);
        setPendingCount(queued.length);
        const deviceToday = getTodayInTimeZone(
          cached.timezone || DEFAULT_TIMEZONE,
        );
        setDateStr(deviceToday);
        const defaultAcc =
          cached.accounts.find((a) => a.id === cached.lastUsedAccountId)?.id ??
          cached.accounts[0]?.id ??
          "";
        setAccountId(defaultAcc);
      }
      setLoading(false);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const deviceTodayIso = useMemo(
    () => getTodayInTimeZone(cache?.timezone || DEFAULT_TIMEZONE),
    [cache?.timezone],
  );

  const activeAccount = useMemo(
    () =>
      cache?.accounts.find((a) => a.id === accountId) ??
      cache?.accounts[0] ??
      null,
    [cache, accountId],
  );
  const currency = activeAccount?.currency ?? cache?.homeCurrency ?? "EGP";
  const maxDecimals = useMemo(
    () => getCurrencyFractionDigits(currency),
    [currency],
  );
  const parsedAmountMinor = useMemo(() => {
    if (!amountInput) return 0;
    return parseDecimalToMinorUnits(amountInput, currency) ?? 0;
  }, [amountInput, currency]);

  const topCategories = useMemo(() => {
    if (!cache) return [];
    const map = new Map(cache.categories.map((c) => [c.id, c]));
    return cache.quickEntryIds
      .map((id) => map.get(id))
      .filter((c): c is ApiCategory => Boolean(c));
  }, [cache]);

  const filteredCategories = useMemo(() => {
    if (!cache) return [];
    if (type === "income") {
      return cache.categories.filter((c) => c.kind === "income");
    }
    return cache.categories.filter((c) => c.kind === "expense" && !c.isSystem);
  }, [cache, type]);

  const handleKeypadPress = useCallback(
    (key: (typeof KEYPAD_KEYS)[number]) => {
      setError(null);
      setSavedNotice(null);
      setAmountInput((prev) => {
        if (key === "back") {
          setAmountLimitHit(false);
          return prev.slice(0, -1);
        }
        if (key === ".") {
          if (maxDecimals === 0 || prev.includes(".")) return prev;
          setAmountLimitHit(false);
          return prev === "" ? "0." : `${prev}.`;
        }
        const dotIdx = prev.indexOf(".");
        if (dotIdx !== -1 && prev.length - dotIdx - 1 >= maxDecimals) {
          return prev;
        }
        const next = prev === "0" ? key : `${prev}${key}`;
        if (exceedsMaxAmount(next, currency)) {
          setAmountLimitHit(true);
          return prev;
        }
        setAmountLimitHit(false);
        return next;
      });
    },
    [maxDecimals, currency],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSavedNotice(null);

    if (!cache || !activeAccount) {
      setError(tOffline("offlinePageNoCache"));
      return;
    }

    if (exceedsMaxAmount(amountInput, currency)) {
      setAmountLimitHit(true);
      return;
    }

    const amountMinor = parseDecimalToMinorUnits(amountInput, currency);
    if (!amountMinor || amountMinor <= 0) {
      setError(tQuick("validationAmount"));
      return;
    }
    if (amountMinor > MAX_AMOUNT_MINOR) {
      setAmountLimitHit(true);
      return;
    }

    // O5: Recompute today on device at the moment of entry from cached timezone.
    const todayNow = getTodayInTimeZone(cache.timezone || DEFAULT_TIMEZONE);
    const effectiveDate = dateStr || todayNow;
    if (effectiveDate > todayNow) {
      setError(tCommon("errorGeneric"));
      return;
    }

    setSubmitting(true);
    try {
      await putOfflineEntry({
        id: crypto.randomUUID(),
        userId: cache.userId,
        accountId: activeAccount.id,
        type,
        amountMinor,
        currency,
        categoryId: selectedCategoryId || null,
        occurredOn: effectiveDate,
        note: note.trim() || null,
        createdAt: new Date().toISOString(),
        status: "pending",
        lastError: null,
        lastStatus: null,
      });

      const updatedQueue = await listOfflineEntriesForUser(cache.userId);
      setPendingCount(updatedQueue.length);
      setAmountInput("");
      setAmountLimitHit(false);
      setNote("");
      setSelectedCategoryId("");
      setDateStr(todayNow);
      setSavedNotice(tOffline("savedLocallyStatus"));
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-8">
      <div className="w-full space-y-5 rounded-2xl border border-border bg-card p-5">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {tApp("name")}
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              <CloudOff className="size-3.5" aria-hidden="true" />
              <span>{tHeader("offlineBadge")}</span>
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {tOffline("offlinePageTitle")}
          </h1>
        </div>

        {loading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {tCommon("loading")}
          </p>
        ) : !cache ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {tOffline("offlinePageNoCache")}
            </p>
            <Button asChild className="w-full">
              <Link href="/">{tOffline("offlinePageBackOnline")}</Link>
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <p
              role="status"
              className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
              {tOffline("offlinePageUsingDeviceData", {
                account: cache.userEmail || cache.userName,
              })}
            </p>

            {/* Expense / Income toggle (offline supports expense and income only) */}
            <div
              role="group"
              aria-label={tQuick("typeLabel")}
              className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
            >
              {(["expense", "income"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={type === option}
                  onClick={() => {
                    setType(option);
                    setSelectedCategoryId("");
                    setError(null);
                  }}
                  className={cn(
                    "min-h-9 rounded-md text-xs font-medium transition-colors",
                    type === option
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tQuick(option)}
                </button>
              ))}
            </div>

            {/* Amount display */}
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-center">
              <p className="text-xs font-medium text-muted-foreground">
                {activeAccount?.name} · {currency}
              </p>
              <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight text-foreground">
                {formatMoney(parsedAmountMinor, currency, locale)}
              </p>
              {amountLimitHit ? (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {tCommon("amountExceedsLimit")}
                </p>
              ) : null}
            </div>

            {/* Keypad */}
            <div
              role="group"
              aria-label={tQuick("keypadLabel")}
              className="grid grid-cols-3 gap-2"
            >
              {KEYPAD_KEYS.map((key) => (
                <Button
                  key={key}
                  type="button"
                  variant="outline"
                  onClick={() => handleKeypadPress(key)}
                  disabled={key === "." && maxDecimals === 0}
                  aria-label={key === "back" ? tQuick("backspace") : key}
                  className="h-11 text-base font-medium tabular-nums"
                >
                  {key === "back" ? (
                    <Delete className="size-4" aria-hidden="true" />
                  ) : (
                    key
                  )}
                </Button>
              ))}
            </div>

            {/* Categories */}
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                {type === "expense" && topCategories.length > 0
                  ? tQuick("categoriesLabel")
                  : tQuick("allCategoriesLabel")}
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {(type === "expense" && topCategories.length > 0
                  ? topCategories
                  : filteredCategories.slice(0, 6)
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    aria-pressed={selectedCategoryId === cat.id}
                    onClick={() =>
                      setSelectedCategoryId((prev) =>
                        prev === cat.id ? "" : cat.id,
                      )
                    }
                    className={cn(
                      "min-h-10 truncate rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors",
                      selectedCategoryId === cat.id
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-foreground hover:bg-muted/60",
                    )}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Account, Date, Note */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor={accountSelectId}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  {tQuick("accountLabel")}
                </label>
                <select
                  id={accountSelectId}
                  value={accountId}
                  onChange={(e) => {
                    setAccountId(e.target.value);
                    setAmountLimitHit(false);
                  }}
                  className="flex min-h-10 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground"
                >
                  {cache.accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={dateInputId}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  {tQuick("dateLabel")}
                </label>
                <Input
                  id={dateInputId}
                  type="date"
                  max={deviceTodayIso}
                  value={dateStr}
                  onChange={(e) => setDateStr(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={noteInputId}
                className="block text-xs font-medium text-muted-foreground"
              >
                {tQuick("noteLabel")}
              </label>
              <Input
                id={noteInputId}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={tQuick("notePlaceholder")}
              />
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {savedNotice ? (
              <p role="status" className="text-sm text-foreground">
                {savedNotice}
              </p>
            ) : null}

            <Button
              type="submit"
              disabled={submitting}
              className="min-h-11 w-full"
            >
              {submitting ? tQuick("saving") : tQuick("save")}
            </Button>

            {pendingCount > 0 ? (
              <p className="text-center text-xs text-muted-foreground">
                {tOffline("offlinePagePendingCount", { count: pendingCount })}
              </p>
            ) : null}

            <div className="pt-1 text-center">
              <Link
                href="/"
                className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                {tOffline("offlinePageBackOnline")}
              </Link>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
