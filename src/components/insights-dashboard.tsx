"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { CelebrationBanner } from "@/components/celebration-banner";
import { useHideAmounts } from "@/components/hide-amounts-provider";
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
import { formatMoney, parseDecimalToMinorUnits } from "@/domain/money";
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
  const whatIfInputId = useId();

  const [data, setData] = useState<ApiInsightsData>(initialData);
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

  const formatCompactAxis = useCallback(
    (minor: number) => formatMoney(minor, currency, locale),
    [currency, locale],
  );

  // Prepare Savings Rate SVG bar chart coordinates.
  const savingsChart = useMemo(() => {
    const rows = data.savingsRate;
    const maxAbsPct = Math.max(
      20,
      ...rows.map((r) => Math.abs(r.savingsRatePercent ?? 0)),
    );
    const maxVal = Math.min(100, Math.ceil(maxAbsPct / 10) * 10);
    return { rows, maxVal };
  }, [data.savingsRate]);

  // Prepare Net Worth SVG line chart coordinates.
  const netWorthChart = useMemo(() => {
    const pts = data.netWorth.points;
    if (pts.length === 0) return null;
    const values = pts.map((p) => p.netWorthMinor);
    let minVal = Math.min(...values);
    let maxVal = Math.max(...values);
    if (minVal === maxVal) {
      minVal = minVal - 1000;
      maxVal = maxVal + 1000;
    }
    const span = maxVal - minVal;
    const width = 560;
    const height = 160;
    const padX = 16;
    const padY = 18;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;

    const coords = pts.map((p, idx) => {
      const x =
        pts.length === 1
          ? padX + plotW / 2
          : padX + (idx / (pts.length - 1)) * plotW;
      const y = padY + plotH - ((p.netWorthMinor - minVal) / span) * plotH;
      return { x, y, point: p };
    });

    const polyline = coords
      .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(" ");

    return { width, height, minVal, maxVal, coords, polyline };
  }, [data.netWorth.points]);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("subtitle", { currency })}
        </p>
      </div>

      {/* Celebratory milestones (goal 25/50/75/100%, streak 4/12/26/52w) */}
      <CelebrationBanner
        celebrations={data.celebrations}
        onDismissed={() => void reload()}
      />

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
              {data.categorySpending.previousPeriodCount > 0 ? (
                <span>
                  ·{" "}
                  {t("categoryVsAvg", {
                    count: data.categorySpending.previousPeriodCount,
                  })}
                </span>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent>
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
                  if (row.categoryId) {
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
                    <li key={row.categoryId ?? "untracked"}>
                      <Link
                        href={href}
                        aria-label={t("categoryOpenActivity", {
                          name: row.categoryName,
                        })}
                        className="group block rounded-lg px-2 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                            <span className="w-10 text-end text-xs tabular-nums text-muted-foreground">
                              {hideAmounts
                                ? "••%"
                                : t("categoryShare", {
                                    percent: row.sharePercent,
                                  })}
                            </span>
                            <ArrowRight
                              className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 rtl:rotate-180"
                              aria-hidden="true"
                            />
                          </div>
                        </div>

                        <div className="mt-2 flex items-center gap-3">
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
                                width: `${Math.max(2, row.sharePercent)}%`,
                              }}
                            />
                          </div>
                          {row.deltaMinor !== null ? (
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                              {deltaSign}
                              <Amount
                                minorUnits={Math.abs(row.deltaMinor)}
                                currency={currency}
                              />
                              {row.deltaPercent !== null && !hideAmounts
                                ? ` (${row.deltaPercent > 0 ? "+" : ""}${row.deltaPercent}%)`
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
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("savingsRateTitle")}</CardTitle>
            <CardDescription>{t("savingsRateDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {savingsChart.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("savingsRateEmpty")}
              </p>
            ) : (
              <>
                <figure className="space-y-2">
                  <div className="h-44 w-full">
                    <svg
                      role="img"
                      aria-label={t("savingsRateChartLabel", {
                        count: savingsChart.rows.length,
                      })}
                      viewBox="0 0 360 160"
                      className="h-full w-full overflow-visible"
                      preserveAspectRatio="none"
                    >
                      {/* Baseline */}
                      <line
                        x1="8"
                        y1="132"
                        x2="352"
                        y2="132"
                        stroke="currentColor"
                        strokeOpacity="0.2"
                        strokeWidth="1"
                      />
                      {savingsChart.rows.map((row, idx) => {
                        const count = savingsChart.rows.length;
                        const slotW = 344 / count;
                        const barW = Math.min(36, slotW * 0.56);
                        const x = 8 + idx * slotW + (slotW - barW) / 2;
                        const pct = Math.max(
                          0,
                          Math.min(100, row.savingsRatePercent ?? 0),
                        );
                        const barH = Math.max(
                          2,
                          (pct / savingsChart.maxVal) * 100,
                        );
                        const y = 132 - barH;
                        const label = row.startDate.slice(5); // MM-DD
                        return (
                          <g key={row.periodId}>
                            <rect
                              x={x}
                              y={y}
                              width={barW}
                              height={barH}
                              rx="4"
                              className="fill-primary"
                              fillOpacity={
                                row.savingsRatePercent !== null &&
                                row.savingsRatePercent < 0
                                  ? 0.35
                                  : 0.85
                              }
                            />
                            {!hideAmounts ? (
                              <text
                                x={x + barW / 2}
                                y={y - 6}
                                textAnchor="middle"
                                className="fill-muted-foreground text-[10px] tabular-nums"
                              >
                                {row.savingsRatePercent !== null
                                  ? `${row.savingsRatePercent}%`
                                  : "—"}
                              </text>
                            ) : null}
                            <text
                              x={x + barW / 2}
                              y="148"
                              textAnchor="middle"
                              className="fill-muted-foreground text-[10px] tabular-nums"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                  <figcaption className="sr-only">
                    {t("savingsRateChartLabel", {
                      count: savingsChart.rows.length,
                    })}
                  </figcaption>
                </figure>

                <details className="rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                    {t("savingsRateTableToggle")}
                  </summary>
                  <div className="overflow-x-auto border-t border-border">
                    <table className="w-full text-start text-xs">
                      <caption className="sr-only">
                        {t("savingsRateTitle")}
                      </caption>
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th scope="col" className="px-3 py-2 text-start font-medium">
                            {t("savingsRateColPeriod")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("savingsRateColIncome")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("savingsRateColSpending")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("savingsRateColSaved")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("savingsRateColRate")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {savingsChart.rows.map((row) => (
                          <tr key={row.periodId}>
                            <th
                              scope="row"
                              className="whitespace-nowrap px-3 py-2 text-start font-normal text-muted-foreground"
                            >
                              {row.startDate}
                            </th>
                            <td className="whitespace-nowrap px-3 py-2 text-end">
                              <Amount
                                minorUnits={row.incomeMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end">
                              <Amount
                                minorUnits={row.spendingMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end font-medium">
                              <Amount
                                minorUnits={row.savedMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">
                              {hideAmounts
                                ? "••%"
                                : row.savingsRatePercent !== null
                                  ? `${row.savingsRatePercent}%`
                                  : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
          </CardContent>
        </Card>

        {/* A3. Net worth over time */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("netWorthTitle")}</CardTitle>
            <CardDescription>{t("netWorthRatesNote")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {data.netWorth.incomplete ? (
              <p role="status" className="text-xs text-muted-foreground">
                {t("netWorthIncomplete", {
                  currencies: data.netWorth.missingRateCurrencies.join(", "),
                })}
              </p>
            ) : null}

            {!netWorthChart ? (
              <p className="text-sm text-muted-foreground">
                {t("netWorthEmpty")}
              </p>
            ) : (
              <>
                <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {netWorthChart.coords[netWorthChart.coords.length - 1]
                      ?.point.monthKey ?? ""}
                  </span>
                  <span className="text-lg font-semibold text-foreground">
                    <Amount
                      minorUnits={
                        netWorthChart.coords[netWorthChart.coords.length - 1]
                          ?.point.netWorthMinor ?? 0
                      }
                      currency={currency}
                    />
                  </span>
                </div>

                <figure className="space-y-2">
                  <div className="h-44 w-full">
                    <svg
                      role="img"
                      aria-label={t("netWorthChartLabel", {
                        count: data.netWorth.points.length,
                      })}
                      viewBox={`0 0 ${netWorthChart.width} ${netWorthChart.height}`}
                      className="h-full w-full overflow-visible"
                    >
                      {/* Horizontal reference grid */}
                      <line
                        x1="16"
                        y1="18"
                        x2="544"
                        y2="18"
                        stroke="currentColor"
                        strokeOpacity="0.12"
                        strokeDasharray="3 3"
                      />
                      <line
                        x1="16"
                        y1="142"
                        x2="544"
                        y2="142"
                        stroke="currentColor"
                        strokeOpacity="0.16"
                      />
                      {!hideAmounts ? (
                        <>
                          <text
                            x="16"
                            y="13"
                            className="fill-muted-foreground text-[11px] tabular-nums"
                          >
                            {formatCompactAxis(netWorthChart.maxVal)}
                          </text>
                          <text
                            x="16"
                            y="156"
                            className="fill-muted-foreground text-[11px] tabular-nums"
                          >
                            {formatCompactAxis(netWorthChart.minVal)}
                          </text>
                        </>
                      ) : null}

                      {netWorthChart.coords.length > 1 ? (
                        <polyline
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="text-primary"
                          points={netWorthChart.polyline}
                        />
                      ) : null}

                      {netWorthChart.coords.map((c) => (
                        <circle
                          key={c.point.date}
                          cx={c.x}
                          cy={c.y}
                          r="4"
                          className="fill-primary stroke-background"
                          strokeWidth="2"
                        />
                      ))}
                    </svg>
                  </div>
                  <figcaption className="sr-only">
                    {t("netWorthChartLabel", {
                      count: data.netWorth.points.length,
                    })}
                  </figcaption>
                </figure>

                <details className="rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                    {t("netWorthTableToggle")}
                  </summary>
                  <div className="overflow-x-auto border-t border-border">
                    <table className="w-full text-start text-xs">
                      <caption className="sr-only">
                        {t("netWorthTitle")}
                      </caption>
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th scope="col" className="px-3 py-2 text-start font-medium">
                            {t("netWorthColMonth")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("netWorthColAssets")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("netWorthColCredit")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("netWorthColInvested")}
                          </th>
                          <th scope="col" className="px-3 py-2 text-end font-medium">
                            {t("netWorthColNetWorth")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {data.netWorth.points.map((pt) => (
                          <tr key={pt.date}>
                            <th
                              scope="row"
                              className="whitespace-nowrap px-3 py-2 text-start font-normal text-muted-foreground"
                            >
                              {pt.monthKey}
                            </th>
                            <td className="whitespace-nowrap px-3 py-2 text-end">
                              <Amount
                                minorUnits={pt.assetsMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end">
                              <Amount
                                minorUnits={pt.creditOwedMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end">
                              <Amount
                                minorUnits={pt.investedMinor}
                                currency={currency}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-end font-medium">
                              <Amount
                                minorUnits={pt.netWorthMinor}
                                currency={currency}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
          </CardContent>
        </Card>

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
                      {t("goalProgressLabel", {
                        percent: data.goal.projection.progressPercent,
                      })}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{
                        width: `${data.goal.projection.progressPercent}%`,
                      }}
                    />
                  </div>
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
                <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
                  <label
                    htmlFor={whatIfInputId}
                    className="block text-sm font-medium text-foreground"
                  >
                    {t("goalWhatIfLabel", { currency })}
                  </label>
                  <AmountInput
                    id={whatIfInputId}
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
