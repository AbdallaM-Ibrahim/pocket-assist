"use client";

import { Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { NameLengthCounter } from "@/components/name-length-counter";
import { PaydayPlanSheet } from "@/components/payday-plan-sheet";
import { PlanOverviewSections } from "@/components/plan-overview-sections";
import {
  RecurringConfirmSheet,
  RecurringSkipDialog,
} from "@/components/recurring-confirm-sheet";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  convertMinorUnitsRational,
  resolveCurrencyPairRate,
} from "@/domain/exchange";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type {
  RecurringIntervalUnit,
  RecurringKind,
} from "@/domain/recurring";
import type {
  ApiAccountOption,
  ApiCategory,
  ApiPaydayPlan,
  ApiPlanSummary,
  ApiRate,
  ApiRecurringItem,
  ApiSubscriptionBurn,
  ApiUpcomingItem,
} from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";

interface PlanManagerProps {
  initialPlan: ApiPlanSummary;
  initialUpcoming: ApiUpcomingItem[];
  initialItems: ApiRecurringItem[];
  initialBurn: ApiSubscriptionBurn;
  accounts: ApiAccountOption[];
  categories: ApiCategory[];
  rates: ApiRate[];
  homeCurrency: string;
  activeCurrencies: string[];
  todayIso: string;
}

export function PlanManager({
  initialPlan,
  initialUpcoming,
  initialItems,
  initialBurn,
  accounts,
  categories,
  rates: initialRates,
  homeCurrency,
  activeCurrencies,
  todayIso,
}: PlanManagerProps) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const [upcoming, setUpcoming] = useState<ApiUpcomingItem[]>(initialUpcoming);
  const [items, setItems] = useState<ApiRecurringItem[]>(initialItems);
  const [burn, setBurn] = useState<ApiSubscriptionBurn>(initialBurn);
  const [rates, setRates] = useState<ApiRate[]>(initialRates);
  const abortRef = useRef<AbortController | null>(null);

  const [confirmingItem, setConfirmingItem] = useState<ApiUpcomingItem | null>(
    null,
  );
  const [skippingItem, setSkippingItem] = useState<ApiUpcomingItem | null>(
    null,
  );
  const [paydayPlan, setPaydayPlan] = useState<ApiPaydayPlan | null>(null);

  // Add / edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ApiRecurringItem | null>(null);
  const [kind, setKind] = useState<RecurringKind>("bill");
  const [name, setName] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [currency, setCurrency] = useState(homeCurrency);
  const [isVariable, setIsVariable] = useState(false);
  const [startsPeriod, setStartsPeriod] = useState(false);
  const [intervalUnit, setIntervalUnit] =
    useState<RecurringIntervalUnit>("month");
  const [intervalCount, setIntervalCount] = useState("1");
  const [nextDueDate, setNextDueDate] = useState(todayIso);
  const [defaultAccountId, setDefaultAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.archived),
    [accounts],
  );

  // F17: AbortController cancellation so an older response cannot restore a just-paid row.
  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const [upRes, recRes, rateRes] = await Promise.all([
        fetch("/api/v1/upcoming?days=30", { signal: controller.signal }),
        fetch("/api/v1/recurring", { signal: controller.signal }),
        fetch("/api/v1/rates", { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (upRes.ok) {
        const data = (await upRes.json()) as { items: ApiUpcomingItem[] };
        if (!controller.signal.aborted) setUpcoming(data.items);
      }
      if (recRes.ok) {
        const data = (await recRes.json()) as {
          items: ApiRecurringItem[];
          subscriptionBurn: ApiSubscriptionBurn;
        };
        if (!controller.signal.aborted) {
          setItems(data.items);
          setBurn(data.subscriptionBurn);
        }
      }
      if (rateRes.ok) {
        const data = (await rateRes.json()) as { rates: ApiRate[] };
        if (!controller.signal.aborted) setRates(data.rates);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }, []);

  useEffect(() => {
    const handler = () => {
      void reload();
    };
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handler);
      abortRef.current?.abort();
    };
  }, [reload]);

  const openCreateModal = (nextKind: RecurringKind) => {
    setEditing(null);
    setKind(nextKind);
    setName("");
    setAmountInput("");
    setCurrency(homeCurrency);
    setIsVariable(false);
    setStartsPeriod(false);
    setIntervalUnit(nextKind === "subscription" ? "year" : "month");
    setIntervalCount("1");
    setNextDueDate(todayIso);
    setDefaultAccountId(
      nextKind === "income" ? (activeAccounts[0]?.id ?? "") : "",
    );
    setCategoryId("");
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (item: ApiRecurringItem) => {
    const digits = getCurrencyFractionDigits(item.currency);
    setEditing(item);
    setKind(item.kind);
    setName(item.name);
    setAmountInput(minorUnitsToDecimalString(item.amountMinor, digits));
    setCurrency(item.currency);
    setIsVariable(item.isVariable);
    setStartsPeriod(item.startsPeriod);
    setIntervalUnit(item.intervalUnit);
    setIntervalCount(String(item.intervalCount));
    setNextDueDate(item.nextDueDate);
    setDefaultAccountId(item.defaultAccountId ?? "");
    setCategoryId(item.categoryId ?? "");
    setFormError(null);
    setModalOpen(true);
  };

  const selectedFormAccount = useMemo(
    () => activeAccounts.find((a) => a.id === defaultAccountId) ?? null,
    [activeAccounts, defaultAccountId],
  );

  // F10: Shared domain rational rate resolver for live account-currency preview.
  const previewAccountAmountMinor = useMemo(() => {
    if (!selectedFormAccount || selectedFormAccount.currency === currency) {
      return null;
    }
    const baseMinor = parseDecimalToMinorUnits(amountInput, currency);
    if (!baseMinor || baseMinor <= 0) return null;

    const resolved = resolveCurrencyPairRate({
      fromCurrency: currency,
      toCurrency: selectedFormAccount.currency,
      homeCurrency,
      toAccount: selectedFormAccount,
      dailyRates: rates,
    });
    if (!resolved) return null;

    try {
      return convertMinorUnitsRational(
        baseMinor,
        currency,
        selectedFormAccount.currency,
        resolved.rate,
      );
    } catch {
      return null;
    }
  }, [selectedFormAccount, currency, amountInput, homeCurrency, rates]);

  // Fetch missing pair rate for live preview in the modal when currencies differ.
  useEffect(() => {
    if (
      !modalOpen ||
      !selectedFormAccount ||
      selectedFormAccount.currency === currency ||
      previewAccountAmountMinor !== null
    ) {
      return;
    }
    const hasPair = rates.some(
      (r) =>
        (r.base === currency && r.quote === selectedFormAccount.currency) ||
        (r.base === selectedFormAccount.currency && r.quote === currency),
    );
    if (hasPair) return;

    let cancelled = false;
    void fetch(
      `/api/v1/rates?base=${encodeURIComponent(currency)}&quote=${encodeURIComponent(selectedFormAccount.currency)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { rates?: ApiRate[] } | null) => {
        if (!cancelled && data?.rates?.length) {
          setRates((prev) => [...prev, ...data.rates!]);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    modalOpen,
    selectedFormAccount,
    currency,
    previewAccountAmountMinor,
    rates,
  ]);

  const formCategories = useMemo(() => {
    const targetKind = kind === "income" ? "income" : "expense";
    return categories.filter((c) => c.kind === targetKind && !c.isSystem);
  }, [categories, kind]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(t("validationName"));
      return;
    }
    if (trimmedName.length > 100) {
      setFormError(tCommon("nameTooLong", { max: 100 }));
      return;
    }

    const amountMinor = parseDecimalToMinorUnits(amountInput, currency);
    if (!amountMinor || amountMinor <= 0) {
      setFormError(t("validationAmount"));
      return;
    }

    if (kind === "income" && !defaultAccountId) {
      setFormError(t("validationAccount"));
      return;
    }

    const countNum = Math.min(60, Math.max(1, Number(intervalCount) || 1));

    setSubmitting(true);
    try {
      const url = editing
        ? `/api/v1/recurring/${editing.id}`
        : "/api/v1/recurring";
      const method = editing ? "PATCH" : "POST";
      const payload: Record<string, unknown> = {
        name: trimmedName,
        amountMinor,
        currency,
        intervalUnit,
        intervalCount: countNum,
        nextDueDate,
        defaultAccountId: defaultAccountId || null,
        categoryId: categoryId || null,
      };
      if (!editing) {
        payload.kind = kind;
      }
      if (kind === "bill") {
        payload.isVariable = isVariable;
      }
      if (kind === "income") {
        payload.startsPeriod = startsPeriod;
      }

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        setFormError(tCommon("errorGeneric"));
        return;
      }

      setModalOpen(false);
      notifyDataChanged();
      router.refresh();
    } catch {
      setFormError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleActive(item: ApiRecurringItem) {
    const res = await fetch(`/api/v1/recurring/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !item.active }),
    });
    if (res.ok) {
      notifyDataChanged();
      router.refresh();
    }
  }

  async function handleDelete(item: ApiRecurringItem) {
    const res = await fetch(`/api/v1/recurring/${item.id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      notifyDataChanged();
      router.refresh();
    }
  }

  const bills = useMemo(
    () => items.filter((i) => i.kind === "bill"),
    [items],
  );
  const subscriptions = useMemo(
    () => items.filter((i) => i.kind === "subscription"),
    [items],
  );
  const incomes = useMemo(
    () => items.filter((i) => i.kind === "income"),
    [items],
  );

  const scheduleLabel = (item: ApiRecurringItem) =>
    item.intervalUnit === "year"
      ? t("everyYears", { count: item.intervalCount })
      : t("everyMonths", { count: item.intervalCount });

  const upcomingKindLabel = (item: ApiUpcomingItem) => {
    switch (item.kind) {
      case "credit_statement":
        return t("reminderStatement");
      case "credit_purchase":
        return t("reminderPurchase");
      case "certificate_expiry":
        return t("reminderCertificate");
      default:
        return null;
    }
  };

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>

      {/* Milestone 4: Afford check, Savings pot, Goal, Minimum monthly saving */}
      <PlanOverviewSections initialPlan={initialPlan} />

      {/* Coming up */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            {t("comingUpTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("comingUpDescription")}
          </p>
        </div>

        {upcoming.length === 0 ? (
          <Card>
            <CardHeader>
              <CardDescription>{t("comingUpEmpty")}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <Card>
            <CardContent className="p-0">
              <ul className="divide-y divide-border">
                {upcoming.map((item) => {
                  const isRecurring = item.recurringItemId !== null;
                  const reminderSub = upcomingKindLabel(item);
                  return (
                    <li
                      key={item.id}
                      className="flex flex-col gap-2.5 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-sm font-medium text-foreground">
                              {item.title}
                            </span>
                            {item.overdue ? (
                              <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
                                {t("overdueBadge")}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {item.date}
                            {reminderSub ? ` · ${reminderSub}` : ""}
                          </p>
                        </div>

                        {item.amountMinor !== null && item.currency ? (
                          <div className="shrink-0 text-end">
                            <div className="text-sm font-semibold">
                              {item.isVariable
                                ? t("variableEstimatePrefix")
                                : ""}
                              <Amount
                                minorUnits={item.amountMinor}
                                currency={item.currency}
                              />
                            </div>
                            {item.currency !== homeCurrency &&
                            item.homeAmountMinor !== null ? (
                              <div className="text-xs text-muted-foreground">
                                <Amount
                                  minorUnits={item.homeAmountMinor}
                                  currency={homeCurrency}
                                />
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {isRecurring ? (
                        <div className="flex shrink-0 items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={
                              item.kind === "income"
                                ? t("receivedActionFor", {
                                    title: item.title,
                                    date: item.date,
                                  })
                                : t("paidActionFor", {
                                    title: item.title,
                                    date: item.date,
                                  })
                            }
                            onClick={() => setConfirmingItem(item)}
                          >
                            {item.kind === "income"
                              ? t("receivedButton")
                              : t("paidButton")}
                          </Button>
                          {!item.startsPeriod ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={t("skipActionFor", {
                                title: item.title,
                                date: item.date,
                              })}
                              onClick={() => setSkippingItem(item)}
                              className="text-xs text-muted-foreground"
                            >
                              {t("skipThisTimeButton")}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>

      {/* Bills */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t("billsTitle")}
          </h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openCreateModal("bill")}
            className="gap-1.5"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t("addBill")}</span>
          </Button>
        </div>

        {bills.length === 0 ? (
          <Card>
            <CardHeader>
              <CardDescription>{t("emptyBills")}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <ul className="space-y-3">
            {bills.map((bill) => (
              <li key={bill.id}>
                <Card className={!bill.active ? "opacity-60" : undefined}>
                  <CardContent className="space-y-3 pt-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-medium text-foreground">
                            {bill.name}
                          </span>
                          {bill.isVariable ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              {t("variableBadge")}
                            </span>
                          ) : null}
                          {!bill.active ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              {t("pausedBadge")}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {scheduleLabel(bill)} ·{" "}
                          {t("nextDueLabel", { date: bill.nextDueDate })}
                          {bill.accountName ? ` · ${bill.accountName}` : ""}
                        </p>
                      </div>

                      <div className="shrink-0 text-end">
                        <div className="text-base font-semibold">
                          {bill.isVariable ? t("variableEstimatePrefix") : ""}
                          <Amount
                            minorUnits={bill.expectedAmountMinor}
                            currency={bill.currency}
                          />
                        </div>
                        {bill.currency !== homeCurrency &&
                        bill.homeAmountMinor !== null ? (
                          <div className="text-xs text-muted-foreground">
                            <Amount
                              minorUnits={bill.homeAmountMinor}
                              currency={homeCurrency}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {/* Wallet-paid bill balance + top-up needed (F9: shows unknown if no FX rate) */}
                    {bill.accountType === "wallet" &&
                    bill.walletBalanceMinor !== null ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
                        <span className="text-muted-foreground">
                          {t("walletBalanceInfo")}:{" "}
                          <strong className="font-medium text-foreground">
                            <Amount
                              minorUnits={bill.walletBalanceMinor}
                              currency={bill.accountCurrency ?? bill.currency}
                            />
                          </strong>
                        </span>
                        <span className="text-muted-foreground">
                          {bill.walletTopUpNeededMinor === null ? (
                            t("walletTopUpUnknown")
                          ) : bill.walletTopUpNeededMinor === 0 ? (
                            t("walletCovered")
                          ) : (
                            <>
                              {t("walletTopUpNeeded")}:{" "}
                              <strong className="font-medium text-foreground">
                                <Amount
                                  minorUnits={bill.walletTopUpNeededMinor}
                                  currency={
                                    bill.accountCurrency ?? bill.currency
                                  }
                                />
                              </strong>
                            </>
                          )}
                        </span>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => openEditModal(bill)}
                      >
                        <Pencil className="size-3.5" aria-hidden="true" />
                        <span>{tCommon("edit")}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleToggleActive(bill)}
                      >
                        {bill.active ? (
                          <Pause className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Play className="size-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {bill.active ? t("pauseAction") : t("resumeAction")}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleDelete(bill)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{tCommon("delete")}</span>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Subscriptions */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t("subscriptionsTitle")}
          </h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openCreateModal("subscription")}
            className="gap-1.5"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t("addSubscription")}</span>
          </Button>
        </div>

        {subscriptions.length > 0 ? (
          <Card>
            <CardContent className="grid gap-4 pt-5 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("monthlyBurnLabel")}
                </p>
                <p className="text-xl font-semibold">
                  <Amount
                    minorUnits={burn.monthlyBurnHomeMinor}
                    currency={homeCurrency}
                  />
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("yearlyBurnLabel")}
                </p>
                <p className="text-xl font-semibold">
                  <Amount
                    minorUnits={burn.yearlyBurnHomeMinor}
                    currency={homeCurrency}
                  />
                </p>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {subscriptions.length === 0 ? (
          <Card>
            <CardHeader>
              <CardDescription>{t("emptySubscriptions")}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <ul className="space-y-3">
            {subscriptions.map((sub) => {
              const m = sub.subscriptionMetrics;
              return (
                <li key={sub.id}>
                  <Card className={!sub.active ? "opacity-60" : undefined}>
                    <CardContent className="space-y-3 pt-5">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-medium text-foreground">
                              {sub.name}
                            </span>
                            {!sub.active ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                                {t("pausedBadge")}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {scheduleLabel(sub)} ·{" "}
                            {m
                              ? m.daysUntilRenewal < 0
                                ? t("overdueByDays", {
                                    days: Math.abs(m.daysUntilRenewal),
                                  })
                                : t("daysUntilRenewal", {
                                    days: m.daysUntilRenewal,
                                  })
                              : t("nextDueLabel", { date: sub.nextDueDate })}
                          </p>
                        </div>

                        <div className="shrink-0 text-end">
                          <div className="text-base font-semibold">
                            <Amount
                              minorUnits={sub.amountMinor}
                              currency={sub.currency}
                            />
                          </div>
                          {sub.currency !== homeCurrency &&
                          sub.homeAmountMinor !== null ? (
                            <div className="text-xs text-muted-foreground">
                              <Amount
                                minorUnits={sub.homeAmountMinor}
                                currency={homeCurrency}
                              />
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {m ? (
                        <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2">
                          <div>
                            <p className="text-muted-foreground">
                              {t("monthlyEquivalentLabel")}
                            </p>
                            <p className="font-medium text-foreground">
                              {m.monthlyEquivalentHomeMinor !== null ? (
                                <Amount
                                  minorUnits={m.monthlyEquivalentHomeMinor}
                                  currency={homeCurrency}
                                />
                              ) : (
                                <Amount
                                  minorUnits={m.monthlyEquivalentMinor}
                                  currency={sub.currency}
                                />
                              )}
                            </p>
                          </div>
                          <div>
                            <p className="text-muted-foreground">
                              {t("setAsideLabel")}
                            </p>
                            <p className="font-medium text-foreground">
                              {m.setAsideHomeMinor !== null ? (
                                <Amount
                                  minorUnits={m.setAsideHomeMinor}
                                  currency={homeCurrency}
                                />
                              ) : (
                                <Amount
                                  minorUnits={m.setAsideMinor}
                                  currency={sub.currency}
                                />
                              )}
                            </p>
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openEditModal(sub)}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>{tCommon("edit")}</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleToggleActive(sub)}
                        >
                          {sub.active ? (
                            <Pause className="size-3.5" aria-hidden="true" />
                          ) : (
                            <Play className="size-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {sub.active ? t("pauseAction") : t("resumeAction")}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleDelete(sub)}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          <span>{tCommon("delete")}</span>
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Expected income */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t("incomeTitle")}
          </h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openCreateModal("income")}
            className="gap-1.5"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t("addIncome")}</span>
          </Button>
        </div>

        {incomes.length === 0 ? (
          <Card>
            <CardHeader>
              <CardDescription>{t("emptyIncome")}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <ul className="space-y-3">
            {incomes.map((inc) => (
              <li key={inc.id}>
                <Card className={!inc.active ? "opacity-60" : undefined}>
                  <CardContent className="space-y-3 pt-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-medium text-foreground">
                            {inc.name}
                          </span>
                          {inc.startsPeriod ? (
                            <span className="rounded bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
                              {t("startsPeriodBadge")}
                            </span>
                          ) : null}
                          {!inc.active ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              {t("pausedBadge")}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {scheduleLabel(inc)} ·{" "}
                          {t("nextDueLabel", { date: inc.nextDueDate })}
                          {inc.accountName ? ` · ${inc.accountName}` : ""}
                        </p>
                      </div>

                      <div className="shrink-0 text-end">
                        <div className="text-base font-semibold">
                          <Amount
                            minorUnits={inc.amountMinor}
                            currency={inc.currency}
                          />
                        </div>
                        {inc.accountCurrency &&
                        inc.accountCurrency !== inc.currency &&
                        inc.expectedAccountAmountMinor !== null ? (
                          <div className="text-xs text-muted-foreground">
                            ≈{" "}
                            <Amount
                              minorUnits={inc.expectedAccountAmountMinor}
                              currency={inc.accountCurrency}
                            />
                          </div>
                        ) : inc.currency !== homeCurrency &&
                          inc.homeAmountMinor !== null ? (
                          <div className="text-xs text-muted-foreground">
                            ≈{" "}
                            <Amount
                              minorUnits={inc.homeAmountMinor}
                              currency={homeCurrency}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => openEditModal(inc)}
                      >
                        <Pencil className="size-3.5" aria-hidden="true" />
                        <span>{tCommon("edit")}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleToggleActive(inc)}
                      >
                        {inc.active ? (
                          <Pause className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Play className="size-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {inc.active ? t("pauseAction") : t("resumeAction")}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleDelete(inc)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{tCommon("delete")}</span>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Add / Edit Recurring Item Modal */}
      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? t("editItemTitle") : t("addItemTitle")}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-name`}
              className="block text-sm font-medium"
            >
              {t("nameLabel")}
            </label>
            <Input
              id={`${idPrefix}-name`}
              type="text"
              required
              value={name}
              aria-invalid={name.trim().length > 100 ? "true" : undefined}
              aria-describedby={
                name.trim().length > 100 ? `${idPrefix}-name-err` : undefined
              }
              onChange={(e) => setName(e.target.value)}
              placeholder={t("namePlaceholder")}
              className="min-h-11 text-base"
            />
            <NameLengthCounter
              value={name}
              max={100}
              errorId={`${idPrefix}-name-err`}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-amount`}
                className="block text-sm font-medium"
              >
                {t("amountLabel")}
              </label>
              <AmountInput
                id={`${idPrefix}-amount`}
                currency={currency}
                required
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="min-h-11 text-base"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-currency`}
                className="block text-sm font-medium"
              >
                {t("currencyLabel")}
              </label>
              <select
                id={`${idPrefix}-currency`}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-base uppercase text-foreground"
              >
                {Array.from(new Set([...activeCurrencies, currency]))
                  .filter(Boolean)
                  .map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* F16: Live preview of expected amount in linked account currency (no hard-coded separator) */}
          {selectedFormAccount &&
          selectedFormAccount.currency !== currency &&
          previewAccountAmountMinor !== null ? (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>
                {t("previewAccountAmount", {
                  currency: selectedFormAccount.currency,
                })}
              </span>
              <Amount
                minorUnits={previewAccountAmountMinor}
                currency={selectedFormAccount.currency}
              />
            </p>
          ) : null}

          {kind === "bill" ? (
            <div className="flex items-center gap-2.5">
              <input
                id={`${idPrefix}-variable`}
                type="checkbox"
                checked={isVariable}
                onChange={(e) => setIsVariable(e.target.checked)}
                className="size-4 rounded border-input accent-primary"
              />
              <label htmlFor={`${idPrefix}-variable`} className="text-sm">
                {t("variableLabel")}
              </label>
            </div>
          ) : null}

          {kind === "income" ? (
            <div className="flex items-center gap-2.5">
              <input
                id={`${idPrefix}-starts-period`}
                type="checkbox"
                checked={startsPeriod}
                onChange={(e) => setStartsPeriod(e.target.checked)}
                className="size-4 rounded border-input accent-primary"
              />
              <label htmlFor={`${idPrefix}-starts-period`} className="text-sm">
                {t("startsPeriodLabel")}
              </label>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-count`}
                className="block text-sm font-medium"
              >
                {t("intervalCountLabel")}
              </label>
              <Input
                id={`${idPrefix}-count`}
                type="text"
                inputMode="numeric"
                value={intervalCount}
                onChange={(e) => setIntervalCount(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-unit`}
                className="block text-sm font-medium"
              >
                {t("intervalUnitLabel")}
              </label>
              <select
                id={`${idPrefix}-unit`}
                value={intervalUnit}
                onChange={(e) =>
                  setIntervalUnit(e.target.value as RecurringIntervalUnit)
                }
                className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
              >
                <option value="month">{t("unitMonth")}</option>
                <option value="year">{t("unitYear")}</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-due`}
                className="block text-sm font-medium"
              >
                {t("nextDueDateLabel")}
              </label>
              <Input
                id={`${idPrefix}-due`}
                type="date"
                required
                value={nextDueDate}
                onChange={(e) => setNextDueDate(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-acc`}
              className="block text-sm font-medium"
            >
              {kind === "income" ? t("accountRequiredLabel") : t("accountLabel")}
            </label>
            <select
              id={`${idPrefix}-acc`}
              value={defaultAccountId}
              required={kind === "income"}
              onChange={(e) => setDefaultAccountId(e.target.value)}
              className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
            >
              {kind !== "income" ? (
                <option value="">{t("noDefaultAccount")}</option>
              ) : null}
              {activeAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-cat`}
              className="block text-sm font-medium"
            >
              {t("categoryLabel")}
            </label>
            <select
              id={`${idPrefix}-cat`}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
            >
              <option value="">{t("noCategory")}</option>
              {formCategories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setModalOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? tCommon("saving") : tCommon("save")}
            </Button>
          </div>
        </form>
      </ModalDialog>

      {/* Paid / Received Confirm Sheet */}
      <RecurringConfirmSheet
        item={confirmingItem}
        accounts={accounts}
        rates={rates}
        homeCurrency={homeCurrency}
        todayIso={todayIso}
        onClose={() => setConfirmingItem(null)}
        onPaydayPlan={(plan) => setPaydayPlan(plan)}
      />

      {/* Payday Plan Sheet (shown right after salary is marked received) */}
      <RecurringSkipDialog
        item={skippingItem}
        onClose={() => setSkippingItem(null)}
        onCompleted={() => void reload()}
      />

      <PaydayPlanSheet
        plan={paydayPlan}
        homeCurrency={homeCurrency}
        onClose={() => setPaydayPlan(null)}
      />
    </div>
  );
}
