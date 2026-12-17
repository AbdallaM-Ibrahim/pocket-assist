"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import { InsightsNetWorthChart } from "@/components/insights-net-worth-chart";
import { InsightsSavingsChart } from "@/components/insights-savings-chart";
import { useOfflineQueue } from "@/components/offline-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { WeeklyRecapCard } from "@/components/weekly-recap-card";
import { computeGoalWhatIfProjection } from "@/domain/insights";
import { parseDecimalToMinorUnits } from "@/domain/money";
import type { ApiInsightsData } from "@/lib/api-types";
import { DATA_CHANGED_EVENT } from "@/lib/events";
import { cn } from "@/lib/utils";

interface InsightsDashboardProps {
  initialData: ApiInsightsData;
}

export function InsightsDashboard({ initialData }: InsightsDashboardProps) {
  const t = useTranslations("insights");
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const { isOnline } = useOfflineQueue();
  const whatIfInputId = useId();

  const [data, setData] = useState<ApiInsightsData>(initialData);
  const [loadedAt, setLoadedAt] = useState<Date>(() => new Date());
  const [extraSavingInput, setExtraSavingInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/v1/insights", {
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) return;
      const next = (await res.json()) as ApiInsightsData;
      if (!controller.signal.aborted) {
        setData(next);
        setLoadedAt(new Date());
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }, []);

  useEffect(() => {
    const handler = () => void reload();
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handler);
      abortRef.current?.abort();
    };
  }, [reload]);

  const currency = data.homeCurrency;

  const formattedLoadedTime = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
      }).format(loadedAt),
    [loadedAt, locale],
  );

  const percentFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 0,
      }),
    [locale],
  );

  const extraMonthlyMinor = useMemo(() => {
    if (!extraSavingInput.trim()) return 0;
    const parsed = parseDecimalToMinorUnits(extraSavingInput, currency);
    return parsed !== null && parsed > 0 ? parsed : 0;
  }, [extraSavingInput, currency]);

  const whatIf = useMemo(() => {
    if (!data.goal) return null;
    return computeGoalWhatIfProjection({
      remainingMinor: data.goal.projection.remainingMinor,
      currentAverageMonthlyGrowthMinor: data.goal.averageMonthlyPotGrowthMinor,
      extraMonthlySavingMinor: extraMonthlyMinor,
      baselineProjectedFinishDate: data.goal.projection.projectedFinishDate,
      targetDate: data.goal.projection.targetDate,
      todayIso: data.todayIso,
    });
  }, [data.goal, data.todayIso, extraMonthlyMinor]);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("subtitle", { currency })}
        </p>
        {!isOnline ? (
          <p
            role="status"
            className="pt-1 text-xs font-medium text-muted-foreground"
          >
            {t("offlineAsOf", { time: formattedLoadedTime })}
          </p>
        ) : null}
      </div>

      {/* B. Weekly recap (always available on Insights) */}
      <WeeklyRecapCard
        recap={data.weeklyRecap}
        streak={data.streak}
        homeCurrency={currency}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* A1. Spending by category */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <CardTitle className="text-base">{t("categoryTitle")}</CardTitle>
              <span className="text-xs text-muted-foreground">
                {data.categorySpending.window.isFallback30Days
                  ? t("categoryFallbackRange", {
                      from: data.categorySpending.window.from,
                      to: data.categorySpending.window.to,
                    })
                  : t("categoryPeriodRange", {
                      from: data.categorySpending.window.from,
                      to: data.categorySpending.window.to,
                    })}
              </span>
            </div>
            <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                {t("categoryTotalLabel")}:{" "}
                <strong className="font-medium text-foreground">
                  <Amount
                    minorUnits={data.categorySpending.totalSpentMinor}
                    currency={currency}
                  />
                </strong>
              </span>
              {data.categorySpending.window.isFallback30Days ? (
                <span>· {t("categoryFallbackComparisonNote")}</span>
              ) : data.categorySpending.previousPeriodCount > 0 ? (
                <span>
                  ·{" "}
                  {t("categoryVsAvg", {
                    count: data.categorySpending.previousPeriodCount,
                  })}
                </span>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.categorySpending.incomplete ? (
              <p role="status" className="text-xs text-muted-foreground">
                {t("categoryIncomplete", {
                  pairs: data.categorySpending.missingRatePairs.join(", "),
                })}
              </p>
            ) : null}

            {data.categorySpending.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("categoryEmpty")}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {data.categorySpending.rows.map((row) => {
                  const params = new URLSearchParams({
                    from: data.categorySpending.window.from,
                    to: data.categorySpending.window.to,
                  });
                  // N7: Untracked drill-down uses the exact same Untracked predicate in Activity.
                  if (row.isUntracked) {
                    params.set("untracked", "1");
                  } else if (row.categoryId) {
                    params.set("categoryId", row.categoryId);
                  }
                  const href = `/activity?${params.toString()}`;
                  const deltaSign =
                    row.deltaMinor !== null
                      ? row.deltaMinor > 0
                        ? "+"
                        : row.deltaMinor < 0
                          ? "−"
                          : ""
                      : "";

                  return (
                    <li key={row.isUntracked ? "untracked" : (row.categoryId ?? row.categoryName)}>
                      <Link
                        href={href}
                        aria-label={t("categoryOpenActivity", {
                          name: row.categoryName,
                        })}
                        className="group block rounded-lg px-2 py-3 motion-safe:transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {row.categoryName}
                            </span>
                            {row.isUntracked ? (
                              <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {t("categoryUntrackedBadge")}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-sm">
                            <span className="font-semibold">
                              <Amount
                                minorUnits={row.currentMinor}
                                currency={currency}
                              />
                            </span>
                            {row.sharePercent !== null ? (
                              <span className="w-10 text-end text-xs tabular-nums text-muted-foreground">
                                {hideAmounts
                                  ? "••"
                                  : percentFormatter.format(
                                      row.sharePercent / 100,
                                    )}
                              </span>
                            ) : null}
                            <ArrowRight
                              className="size-3.5 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 rtl:rotate-180"
                              aria-hidden="true"
                            />
                          </div>
                        </div>

                        <div className="mt-2 flex items-center gap-3">
                          {hideAmounts ? (
                            <div
                              aria-hidden="true"
                              className="h-1.5 flex-1 rounded-full bg-muted"
                            />
                          ) : row.sharePercent !== null ? (
                            <div
                              aria-hidden="true"
                              className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
                            >
                              <div
                                className={cn(
                                  "h-full rounded-full",
                                  row.isUntracked
                                    ? "bg-muted-foreground/60"
                                    : "bg-primary",
                                )}
                                style={{
                                  inlineSize: `${row.currentMinor > 0 ? Math.max(2, row.sharePercent) : 0}%`,
                                }}
                              />
                            </div>
                          ) : null}
                          {!hideAmounts && row.deltaMinor !== null ? (
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                              {deltaSign}
                              <Amount
                                minorUnits={Math.abs(row.deltaMinor)}
                                currency={currency}
                              />
                              {row.deltaPercent !== null
                                ? ` (${row.deltaPercent > 0 ? "+" : ""}${percentFormatter.format(row.deltaPercent / 100)})`
                                : ""}
                            </span>
                          ) : null}
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* A2. Savings rate per period */}
        <InsightsSavingsChart rows={data.savingsRate} currency={currency} />

        {/* A3. Net worth over time */}
        <InsightsNetWorthChart netWorth={data.netWorth} currency={currency} />

        {/* A4. Goal projection + live What-if */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("goalTitle")}</CardTitle>
            {data.goal ? (
              <CardDescription>{data.goal.projection.name}</CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-5">
            {!data.goal ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                  {t("goalEmpty")}
                </p>
                <Button asChild size="sm" variant="outline">
                  <Link href="/plan">{t("goalOpenPlan")}</Link>
                </Button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="font-semibold">
                      <Amount
                        minorUnits={data.goal.projection.progressMinor}
                        currency={currency}
                      />{" "}
                      <span className="font-normal text-muted-foreground">
                        /{" "}
                        <Amount
                          minorUnits={data.goal.projection.targetAmountMinor}
                          currency={currency}
                        />
                      </span>
                    </span>
                    <span className="text-xs font-medium tabular-nums text-muted-foreground">
                      {hideAmounts
                        ? t("hiddenProgressPlaceholder")
                        : t("goalProgressLabel", {
                            percent: data.goal.projection.progressPercent,
                          })}
                    </span>
                  </div>
                  {hideAmounts ? (
                    <div
                      aria-hidden="true"
                      className="h-2 w-full rounded-full bg-muted"
                    />
                  ) : (
                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary motion-safe:transition-all"
                        style={{
                          inlineSize: `${data.goal.projection.progressPercent}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      {t("goalSavedPart")}:{" "}
                      <Amount
                        minorUnits={data.goal.projection.potBalanceMinor}
                        currency={currency}
                      />{" "}
                      · {t("goalInvestedPart")}:{" "}
                      <Amount
                        minorUnits={data.goal.projection.investedTotalMinor}
                        currency={currency}
                      />
                    </span>
                    <span>
                      {t.rich("goalCurrentPace", {
                        amount: () => (
                          <Amount
                            minorUnits={data.goal!.averageMonthlyPotGrowthMinor}
                            currency={currency}
                          />
                        ),
                      })}
                    </span>
                  </div>
                  <p className="text-sm text-foreground">
                    {data.goal.projection.projectedFinishDate
                      ? t("goalProjectedDate", {
                          date: data.goal.projection.projectedFinishDate,
                        })
                      : t("goalNoProjection")}
                  </p>
                </div>

                {/* Live What-if control (pure client projection; no persistence) */}
                <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
                  <label
                    htmlFor={whatIfInputId}
                    className="block text-sm font-medium text-foreground"
                  >
                    {t("goalWhatIfLabel", { currency })}
                  </label>
                  <AmountInput
                    id={whatIfInputId}
                    currency={currency}
                    value={extraSavingInput}
                    placeholder={t("goalWhatIfPlaceholder")}
                    onChange={(e) => setExtraSavingInput(e.target.value)}
                    className="max-w-xs"
                  />
                  {whatIf && extraMonthlyMinor > 0 ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="space-y-1 text-sm"
                    >
                      {whatIf.projectedFinishDate ? (
                        <>
                          <p className="font-medium text-foreground">
                            {t("goalWhatIfResult", {
                              date: whatIf.projectedFinishDate,
                            })}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {whatIf.daysEarlier !== null &&
                            whatIf.daysEarlier > 0
                              ? `${t("goalWhatIfEarlier", { days: whatIf.daysEarlier })} · `
                              : ""}
                            {whatIf.status === "on_track"
                              ? t("goalWhatIfOnTrack", {
                                  date: data.goal.projection.targetDate,
                                })
                              : t("goalWhatIfBehind", {
                                  date: data.goal.projection.targetDate,
                                })}
                          </p>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {t("goalNoProjection")}
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
