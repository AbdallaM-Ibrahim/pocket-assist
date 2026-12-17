"use client";

import { Flame } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Amount } from "@/components/amount";
import { CelebrationBanner } from "@/components/celebration-banner";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import { HomeUpcoming } from "@/components/home-upcoming";
import { useOfflineQueue } from "@/components/offline-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { WeeklyRecapCard } from "@/components/weekly-recap-card";
import { getTodayInTimeZone } from "@/domain/dates";
import type { StreakSummary, WeeklyRecapSummary } from "@/domain/insights";
import type {
  ApiAccountOption,
  ApiCelebrationsState,
  ApiHomeCheckInState,
  ApiHomeRetentionData,
  ApiPlanSummary,
  ApiRate,
  ApiUpcomingItem,
} from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";
import { cn } from "@/lib/utils";

interface HomeDashboardProps {
  initialPlan: ApiPlanSummary;
  initialUpcoming: ApiUpcomingItem[];
  accounts: ApiAccountOption[];
  rates: ApiRate[];
  initialWeeklyRecap: WeeklyRecapSummary;
  initialStreak: StreakSummary;
  initialCelebrations: ApiCelebrationsState;
  initialCheckIn: ApiHomeCheckInState;
}

export function HomeDashboard({
  initialPlan,
  initialUpcoming,
  accounts,
  rates,
  initialWeeklyRecap,
  initialStreak,
  initialCelebrations,
  initialCheckIn,
}: HomeDashboardProps) {
  const t = useTranslations("home");
  const tInsights = useTranslations("insights");
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const { isOnline } = useOfflineQueue();
  const offlineActionNoteId = useId();

  const [plan, setPlan] = useState<ApiPlanSummary>(initialPlan);
  const [loadedAt, setLoadedAt] = useState<Date>(() => new Date());
  const [currentLocalDate, setCurrentLocalDate] = useState<string>(
    initialPlan.todayIso,
  );
  const planTodayRef = useRef(initialPlan.todayIso);
  useEffect(() => {
    planTodayRef.current = plan.todayIso;
  }, [plan.todayIso]);
  const [weeklyRecap, setWeeklyRecap] =
    useState<WeeklyRecapSummary>(initialWeeklyRecap);
  const [streak, setStreak] = useState<StreakSummary>(initialStreak);
  const [celebrations, setCelebrations] =
    useState<ApiCelebrationsState>(initialCelebrations);
  const [checkIn, setCheckIn] = useState<ApiHomeCheckInState>(initialCheckIn);
  const [savingCheckIn, setSavingCheckIn] = useState(false);
  const [checkInNotice, setCheckInNotice] = useState<string | null>(null);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [salaryConfirmTrigger, setSalaryConfirmTrigger] = useState<{
    id: string;
    seq: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const formattedLoadedTime = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
      }).format(loadedAt),
    [loadedAt, locale],
  );

  const reloadPlan = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const [planRes, retentionRes] = await Promise.all([
        fetch("/api/v1/plan", { signal: controller.signal }),
        fetch("/api/v1/insights?scope=home", { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (planRes.ok) {
        const data = (await planRes.json()) as ApiPlanSummary;
        if (!controller.signal.aborted) {
          setPlan(data);
          setCurrentLocalDate(data.todayIso);
          setLoadedAt(new Date());
        }
      }
      if (retentionRes.ok) {
        const ret = (await retentionRes.json()) as ApiHomeRetentionData;
        if (!controller.signal.aborted) {
          setWeeklyRecap(ret.weeklyRecap);
          setStreak(ret.streak);
          setCelebrations(ret.celebrations);
          setCheckIn(ret.checkIn);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }, []);

  useEffect(() => {
    const handler = () => {
      void reloadPlan();
    };
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handler);
      abortRef.current?.abort();
    };
  }, [reloadPlan]);

  // Hide stale per-day figure and refresh when the tab becomes visible or local midnight passes.
  useEffect(() => {
    const getDeviceToday = () => {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return getTodayInTimeZone(tz);
      } catch {
        return getTodayInTimeZone(null);
      }
    };

    const checkLocalDate = () => {
      const todayNow = getDeviceToday();
      setCurrentLocalDate(todayNow);
      if (
        todayNow !== planTodayRef.current &&
        (typeof navigator === "undefined" || navigator.onLine)
      ) {
        void reloadPlan();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        checkLocalDate();
      }
    };

    // Check immediately in case SSR date already differs, then on visibility/focus and every minute.
    const initTimer = window.setTimeout(checkLocalDate, 0);
    const interval = window.setInterval(checkLocalDate, 60_000);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", checkLocalDate);

    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", checkLocalDate);
    };
  }, [reloadPlan]);

  const handleNothingToday = useCallback(async () => {
    setSavingCheckIn(true);
    setCheckInNotice(null);
    try {
      const res = await fetch("/api/v1/check-ins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ occurredOn: checkIn.todayIso }),
      });
      if (res.ok) {
        setCheckIn((prev) => ({
          ...prev,
          hasCheckInToday: true,
          showEveningPrompt: false,
        }));
        setCheckInNotice(t("checkInRecorded"));
        notifyDataChanged();
      }
    } finally {
      setSavingCheckIn(false);
    }
  }, [checkIn.todayIso, t]);

  const currency = plan.homeCurrency;
  const isIncomplete = plan.incomplete;
  const isOverspent = !isIncomplete && plan.safeToSpendMinor < 0;
  const isSnapshotStaleDate = currentLocalDate !== plan.todayIso;

  const chips = [
    { key: "bills", label: t("chipBills"), amount: plan.breakdown.billsReservedMinor },
    { key: "card", label: t("chipCard"), amount: plan.breakdown.creditOwedMinor },
    { key: "setAsides", label: t("chipSetAsides"), amount: plan.breakdown.setAsidesMinor },
    { key: "saving", label: t("chipSaving"), amount: plan.breakdown.potBalanceMinor },
  ];

  return (
    <div className="space-y-8">
      {/* Hero Safe-to-Spend */}
      <section className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-muted-foreground">
              {t("safeToSpendLabel")}
            </p>
            {!isOnline ? (
              <p
                role="status"
                className="text-xs font-medium text-muted-foreground"
              >
                {t("offlineAsOf", { time: formattedLoadedTime })}
              </p>
            ) : null}
          </div>
          <div
            className={cn(
              "text-5xl font-semibold tracking-tight sm:text-6xl",
              isOverspent && "text-destructive",
              isIncomplete && "text-muted-foreground",
            )}
          >
            {isIncomplete ? (
              <span>{t("incompleteHeroLabel")}</span>
            ) : (
              <Amount minorUnits={plan.safeToSpendMinor} currency={currency} />
            )}
          </div>
          {isIncomplete ? (
            <p role="status" className="pt-1 text-sm text-muted-foreground">
              {t("incompleteHeroNote", {
                pairs: plan.missingRatePairs.join(", "),
              })}
            </p>
          ) : plan.nextSalary &&
            plan.daysUntilSalary !== null &&
            plan.daysUntilSalary <= 0 ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 pt-1 text-sm text-muted-foreground">
              <span>
                {t("salaryExpectedOn", {
                  date: plan.nextSalary.nextDueDate,
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!isOnline}
                aria-describedby={!isOnline ? offlineActionNoteId : undefined}
                onClick={() =>
                  setSalaryConfirmTrigger((prev) => ({
                    id: plan.nextSalary!.id,
                    seq: (prev?.seq ?? 0) + 1,
                  }))
                }
                className="h-8 px-2.5 text-xs"
              >
                {t("salaryReceivedAction")}
              </Button>
              {plan.lateSalary.bridgeDays !== null ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t("salaryBridgeCovers", {
                      days: plan.lateSalary.bridgeDays,
                    })}
                  </span>
                </>
              ) : null}
              {streak.currentWeeks > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <Link
                    href="/insights"
                    className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Flame className="size-3.5" aria-hidden="true" />
                    <span>
                      {t("streakQuiet", { weeks: streak.currentWeeks })}
                    </span>
                  </Link>
                </>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-sm text-muted-foreground">
              {!isSnapshotStaleDate &&
              plan.nextSalary &&
              plan.perDayMinor !== null ? (
                <>
                  <span>
                    {t.rich("perDayCaption", {
                      amount: () => (
                        <Amount
                          minorUnits={plan.perDayMinor!}
                          currency={currency}
                        />
                      ),
                    })}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span>
                {!plan.nextSalary || plan.daysUntilSalary === null
                  ? t("noSalarySet")
                  : t("daysToSalary", { days: plan.daysUntilSalary })}
              </span>
              {streak.currentWeeks > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <Link
                    href="/insights"
                    className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Flame className="size-3.5" aria-hidden="true" />
                    <span>{t("streakQuiet", { weeks: streak.currentWeeks })}</span>
                  </Link>
                </>
              ) : null}
            </div>
          )}
        </div>

        {/* Evening one-tap "Nothing today" check-in */}
        {checkIn.showEveningPrompt ? (
          <Card className="border-border bg-muted/30">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-medium text-foreground">
                  {t("checkInPromptTitle")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("checkInPromptDescription")}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!isOnline || savingCheckIn}
                onClick={() => void handleNothingToday()}
              >
                {savingCheckIn
                  ? t("checkInSaving")
                  : t("checkInNothingToday")}
              </Button>
            </CardContent>
          </Card>
        ) : checkInNotice ? (
          <p role="status" className="text-xs text-muted-foreground">
            {checkInNotice}
          </p>
        ) : null}

        {/* Weekly recap card (Friday..Sunday until dismissed for the week) */}
        {weeklyRecap.showOnHome ? (
          <WeeklyRecapCard
            recap={weeklyRecap}
            streak={streak}
            homeCurrency={currency}
            dismissible
            onDismissed={() =>
              setWeeklyRecap((prev) => ({ ...prev, showOnHome: false }))
            }
          />
        ) : null}

        {/* Overspend goal-days notice */}
        {isOverspent ? (
          <div
            role="status"
            className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {plan.overspendGoalDays !== null
              ? t("overspentNotice", { days: plan.overspendGoalDays })
              : t("overspentNoGoalDays")}
          </div>
        ) : null}

        {/* Catch-up nudge after 3+ quiet days */}
        {plan.needsCatchUp && plan.daysSinceLastActivity !== null ? (
          <Card className="border-border bg-muted/30">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-medium text-foreground">
                  {t("catchUpTitle")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("catchUpDescription", {
                    days: plan.daysSinceLastActivity,
                  })}
                </p>
              </div>
              {!isOnline ? (
                <div className="flex flex-col items-end gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled
                    aria-describedby={offlineActionNoteId}
                  >
                    {t("catchUpAction")}
                  </Button>
                  <span
                    id={offlineActionNoteId}
                    className="text-[11px] text-muted-foreground"
                  >
                    {t("offlineActionDisabled")}
                  </span>
                </div>
              ) : (
                <Button asChild size="sm" variant="outline">
                  <Link href="/catch-up">{t("catchUpAction")}</Link>
                </Button>
              )}
            </CardContent>
          </Card>
        ) : null}

        {/* Reserved chips — tap any chip to open breakdown */}
        <div className="flex flex-wrap gap-2">
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => setBreakdownOpen(true)}
              className="inline-flex min-h-10 items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="text-muted-foreground">{chip.label}</span>
              <Amount minorUnits={chip.amount} currency={currency} />
            </button>
          ))}
        </div>

        {plan.missingRateCurrencies.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("missingRatesNotice", {
              currencies: plan.missingRateCurrencies.join(", "),
            })}
          </p>
        ) : null}
      </section>

      {/* Thin Goal Strip */}
      {plan.goal ? (
        <Link
          href="/plan"
          className="block rounded-xl border border-border bg-card px-5 py-3.5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate font-medium text-foreground">
              {plan.goal.name}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {plan.goal.projectedFinishDate
                ? plan.goal.status === "on_track"
                  ? t("goalStripOnTrack", {
                      date: plan.goal.projectedFinishDate,
                    })
                  : t("goalStripBehind", {
                      date: plan.goal.projectedFinishDate,
                    })
                : t("goalStripNoProjection", { date: plan.goal.targetDate })}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            {hideAmounts ? (
              <>
                <div
                  aria-hidden="true"
                  className="h-1.5 flex-1 rounded-full bg-muted"
                />
                <span className="shrink-0 text-xs text-muted-foreground">
                  {tInsights("hiddenProgressPlaceholder")}
                </span>
              </>
            ) : (
              <>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary motion-safe:transition-all"
                    style={{ inlineSize: `${plan.goal.progressPercent}%` }}
                  />
                </div>
                <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
                  {plan.goal.progressPercent}%
                </span>
              </>
            )}
          </div>
        </Link>
      ) : null}

      {/* Next 3 Upcoming Items */}
      <HomeUpcoming
        initialItems={initialUpcoming}
        accounts={accounts}
        rates={rates}
        homeCurrency={currency}
        todayIso={plan.todayIso}
        offlineDisabled={!isOnline}
        confirmTrigger={salaryConfirmTrigger}
      />

      {/* N10: Celebration banner positioned below main content so its arrival never shifts hero or controls */}
      <CelebrationBanner
        celebrations={celebrations}
        onDismissed={() => void reloadPlan()}
      />

      {/* Safe-to-Spend Breakdown Modal */}
      <ModalDialog
        open={breakdownOpen}
        onClose={() => setBreakdownOpen(false)}
        title={t("breakdownTitle")}
        variant="sheet"
      >
        <dl className="divide-y divide-border text-sm">
          <div className="flex items-center justify-between py-3">
            <dt className="text-muted-foreground">{t("breakdownSpendable")}</dt>
            <dd className="font-medium">
              <Amount
                minorUnits={plan.breakdown.spendableCashMinor}
                currency={currency}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between py-3">
            <dt className="text-muted-foreground">{t("breakdownPot")}</dt>
            <dd className="font-medium">
              −{" "}
              <Amount
                minorUnits={plan.breakdown.potBalanceMinor}
                currency={currency}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between py-3">
            <dt className="text-muted-foreground">{t("breakdownBills")}</dt>
            <dd className="font-medium">
              −{" "}
              <Amount
                minorUnits={plan.breakdown.billsReservedMinor}
                currency={currency}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between py-3">
            <dt className="text-muted-foreground">{t("breakdownCard")}</dt>
            <dd className="font-medium">
              −{" "}
              <Amount
                minorUnits={plan.breakdown.creditOwedMinor}
                currency={currency}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between py-3">
            <dt className="text-muted-foreground">
              {t("breakdownSetAsides")}
            </dt>
            <dd className="font-medium">
              −{" "}
              <Amount
                minorUnits={plan.breakdown.setAsidesMinor}
                currency={currency}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between py-3.5 text-base font-semibold">
            <dt>{t("breakdownResult")}</dt>
            <dd className={cn(isOverspent && "text-destructive")}>
              <Amount minorUnits={plan.safeToSpendMinor} currency={currency} />
            </dd>
          </div>
        </dl>
      </ModalDialog>
    </div>
  );
}
