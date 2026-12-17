"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useMemo } from "react";
import { Amount } from "@/components/amount";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { PeriodSavingsRateRow } from "@/domain/insights";

interface InsightsSavingsChartProps {
  rows: PeriodSavingsRateRow[];
  currency: string;
}

const SCALE_MAX = 100;
const SCALE_MIN = -100;

export function InsightsSavingsChart({
  rows,
  currency,
}: InsightsSavingsChartProps) {
  const t = useTranslations("insights");
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const tableId = useId();
  const summaryId = useId();

  const percentFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 0,
      }),
    [locale],
  );

  const formatPercent = (pct: number) => percentFormatter.format(pct / 100);

  const incompletePairs = useMemo(() => {
    const pairs = new Set<string>();
    for (const r of rows) {
      if (r.incomplete) {
        for (const p of r.missingRatePairs) pairs.add(p);
      }
    }
    return Array.from(pairs).sort();
  }, [rows]);

  const trendSummary = useMemo(() => {
    if (rows.length === 0) return "";
    const latestWithRate = [...rows]
      .reverse()
      .find((r) => r.savingsRatePercent !== null);
    if (!latestWithRate || latestWithRate.savingsRatePercent === null) {
      return t("savingsRateTrendNoData", { count: rows.length });
    }
    return t("savingsRateTrendSummary", {
      count: rows.length,
      latest: formatPercent(latestWithRate.savingsRatePercent),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, locale, t]);

  // SVG geometry for signed scale [-100, +100] with visible zero line at y = 76.
  const zeroY = 76;
  const halfHeight = 52; // +100% -> y = 24, -100% -> y = 128

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{t("savingsRateTitle")}</CardTitle>
        <CardDescription>{t("savingsRateDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {incompletePairs.length > 0 ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("savingsRateIncomplete", {
              pairs: incompletePairs.join(", "),
            })}
          </p>
        ) : null}

        {rows.length < 2 ? (
          <p className="text-sm text-muted-foreground">
            {rows.length === 0
              ? t("savingsRateEmpty")
              : t("savingsRateNeedTwoPeriods")}
          </p>
        ) : (
          <>
            {hideAmounts ? (
              <div
                role="status"
                className="flex h-44 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 px-4 text-center text-xs text-muted-foreground"
              >
                {t("hiddenChartPlaceholder")}
              </div>
            ) : (
              <figure className="space-y-2">
                <p id={summaryId} className="text-xs text-muted-foreground">
                  {trendSummary}
                </p>
                <div className="h-48 w-full">
                  <svg
                    role="img"
                    aria-label={t("savingsRateChartLabel", {
                      count: rows.length,
                    })}
                    aria-describedby={`${summaryId} ${tableId}`}
                    viewBox="0 0 360 164"
                    className="h-full w-full overflow-visible"
                  >
                    {/* Top (+100%) and bottom (-100%) reference lines */}
                    <line
                      x1="28"
                      y1={zeroY - halfHeight}
                      x2="352"
                      y2={zeroY - halfHeight}
                      stroke="currentColor"
                      strokeOpacity="0.1"
                      strokeDasharray="3 3"
                    />
                    <line
                      x1="28"
                      y1={zeroY + halfHeight}
                      x2="352"
                      y2={zeroY + halfHeight}
                      stroke="currentColor"
                      strokeOpacity="0.1"
                      strokeDasharray="3 3"
                    />
                    {/* Visible zero line */}
                    <line
                      x1="28"
                      y1={zeroY}
                      x2="352"
                      y2={zeroY}
                      stroke="currentColor"
                      strokeOpacity="0.35"
                      strokeWidth="1.2"
                    />
                    {/* Y-axis signed labels */}
                    <text
                      x="24"
                      y={zeroY - halfHeight + 3}
                      textAnchor="end"
                      className="fill-muted-foreground text-[9px] tabular-nums"
                    >
                      {formatPercent(SCALE_MAX)}
                    </text>
                    <text
                      x="24"
                      y={zeroY + 3}
                      textAnchor="end"
                      className="fill-muted-foreground text-[9px] tabular-nums"
                    >
                      {formatPercent(0)}
                    </text>
                    <text
                      x="24"
                      y={zeroY + halfHeight + 3}
                      textAnchor="end"
                      className="fill-muted-foreground text-[9px] tabular-nums"
                    >
                      {formatPercent(SCALE_MIN)}
                    </text>

                    {rows.map((row, idx) => {
                      const count = rows.length;
                      const slotW = 324 / count;
                      const barW = Math.min(34, slotW * 0.56);
                      const x = 28 + idx * slotW + (slotW - barW) / 2;
                      const centerX = x + barW / 2;
                      const label = row.startDate.slice(5); // MM-DD

                      if (row.savingsRatePercent === null) {
                        // Distinct "no data" rendering (dashed box + em-dash, no filled bar)
                        return (
                          <g key={row.periodId}>
                            <rect
                              x={x}
                              y={zeroY - 10}
                              width={barW}
                              height={20}
                              rx="3"
                              fill="none"
                              stroke="currentColor"
                              strokeOpacity="0.3"
                              strokeDasharray="3 2"
                            />
                            <text
                              x={centerX}
                              y={zeroY + 3}
                              textAnchor="middle"
                              className="fill-muted-foreground text-[10px]"
                            >
                              —
                            </text>
                            <text
                              x={centerX}
                              y="150"
                              textAnchor="middle"
                              className="fill-muted-foreground text-[9px] tabular-nums"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      }

                      const rawPct = row.savingsRatePercent;
                      const clampedHigh = rawPct > SCALE_MAX;
                      const clampedLow = rawPct < SCALE_MIN;
                      const clampedPct = Math.max(
                        SCALE_MIN,
                        Math.min(SCALE_MAX, rawPct),
                      );
                      const barH = Math.max(
                        2,
                        (Math.abs(clampedPct) / SCALE_MAX) * halfHeight,
                      );
                      const isPositive = clampedPct >= 0;
                      const y = isPositive ? zeroY - barH : zeroY;

                      return (
                        <g key={row.periodId}>
                          <rect
                            x={x}
                            y={y}
                            width={barW}
                            height={barH}
                            rx="3"
                            className={
                              isPositive ? "fill-primary" : "fill-destructive"
                            }
                            fillOpacity={row.isCurrent ? 0.55 : 0.85}
                          />
                          {/* Explicit clamp marker when beyond [-100%, +100%] */}
                          {clampedHigh ? (
                            <polygon
                              points={`${centerX},${y - 7} ${centerX - 4},${y - 2} ${centerX + 4},${y - 2}`}
                              className="fill-primary"
                            >
                              <title>{t("savingsRateClamped")}</title>
                            </polygon>
                          ) : null}
                          {clampedLow ? (
                            <polygon
                              points={`${centerX},${y + barH + 7} ${centerX - 4},${y + barH + 2} ${centerX + 4},${y + barH + 2}`}
                              className="fill-destructive"
                            >
                              <title>{t("savingsRateClamped")}</title>
                            </polygon>
                          ) : null}
                          <text
                            x={centerX}
                            y={
                              isPositive
                                ? y - (clampedHigh ? 10 : 5)
                                : y + barH + (clampedLow ? 16 : 11)
                            }
                            textAnchor="middle"
                            className="fill-muted-foreground text-[9px] tabular-nums"
                          >
                            {formatPercent(rawPct)}
                          </text>
                          <text
                            x={centerX}
                            y="150"
                            textAnchor="middle"
                            className="fill-muted-foreground text-[9px] tabular-nums"
                          >
                            {label}
                            {row.isCurrent ? "*" : ""}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
                <figcaption className="sr-only">{trendSummary}</figcaption>
              </figure>
            )}

            <details className="rounded-lg border border-border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                {t("savingsRateTableToggle")}
              </summary>
              <div className="overflow-x-auto border-t border-border">
                <table id={tableId} className="w-full text-start text-xs">
                  <caption className="sr-only">
                    {t("savingsRateTitle")}
                  </caption>
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th
                        scope="col"
                        className="px-3 py-2 text-start font-medium"
                      >
                        {t("savingsRateColPeriod")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("savingsRateColIncome")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("savingsRateColSpending")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("savingsRateColSaved")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("savingsRateColRate")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((row) => (
                      <tr key={row.periodId}>
                        <th
                          scope="row"
                          className="whitespace-nowrap px-3 py-2 text-start font-normal text-muted-foreground"
                        >
                          <span>{row.startDate}</span>
                          {row.isCurrent ? (
                            <span className="ms-1.5 rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                              {t("savingsRateInProgress")}
                            </span>
                          ) : null}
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
                            ? "••"
                            : row.savingsRatePercent !== null
                              ? formatPercent(row.savingsRatePercent)
                              : t("savingsRateNoData")}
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
  );
}
