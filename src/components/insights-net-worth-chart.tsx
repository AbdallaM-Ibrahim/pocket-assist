"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useId, useMemo } from "react";
import { Amount } from "@/components/amount";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { NetWorthHistory } from "@/domain/insights";
import { formatMoney } from "@/domain/money";

interface InsightsNetWorthChartProps {
  netWorth: NetWorthHistory;
  currency: string;
}

export function InsightsNetWorthChart({
  netWorth,
  currency,
}: InsightsNetWorthChartProps) {
  const t = useTranslations("insights");
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const tableId = useId();
  const summaryId = useId();

  const formatCompactAxis = useCallback(
    (minor: number) => formatMoney(minor, currency, locale),
    [currency, locale],
  );

  const chart = useMemo(() => {
    const pts = netWorth.points;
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
  }, [netWorth.points]);

  const trendSummary = useMemo(() => {
    const pts = netWorth.points;
    if (pts.length === 0) return "";
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (pts.length === 1 || first.netWorthMinor === last.netWorthMinor) {
      return t("netWorthTrendFlat", {
        end: formatCompactAxis(last.netWorthMinor),
        count: pts.length,
      });
    }
    if (last.netWorthMinor > first.netWorthMinor) {
      return t("netWorthTrendUp", {
        start: formatCompactAxis(first.netWorthMinor),
        startMonth: first.monthKey,
        end: formatCompactAxis(last.netWorthMinor),
        endMonth: last.monthKey,
      });
    }
    return t("netWorthTrendDown", {
      start: formatCompactAxis(first.netWorthMinor),
      startMonth: first.monthKey,
      end: formatCompactAxis(last.netWorthMinor),
      endMonth: last.monthKey,
    });
  }, [netWorth.points, formatCompactAxis, t]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{t("netWorthTitle")}</CardTitle>
        <CardDescription>{t("netWorthRatesNote")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {netWorth.incomplete ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("netWorthIncomplete", {
              pairs: netWorth.missingRatePairs.join(", "),
            })}
          </p>
        ) : null}

        {!chart || netWorth.points.length < 2 ? (
          <p className="text-sm text-muted-foreground">
            {netWorth.points.length === 0
              ? t("netWorthEmpty")
              : t("netWorthNeedTwoPoints")}
          </p>
        ) : (
          <>
            <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {chart.coords[chart.coords.length - 1]?.point.monthKey ?? ""}
              </span>
              <span className="text-lg font-semibold text-foreground">
                <Amount
                  minorUnits={
                    chart.coords[chart.coords.length - 1]?.point.netWorthMinor ??
                    0
                  }
                  currency={currency}
                />
              </span>
            </div>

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
                <div className="h-44 w-full">
                  <svg
                    role="img"
                    aria-label={t("netWorthChartLabel", {
                      count: netWorth.points.length,
                    })}
                    aria-describedby={`${summaryId} ${tableId}`}
                    viewBox={`0 0 ${chart.width} ${chart.height}`}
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
                    <text
                      x="16"
                      y="13"
                      className="fill-muted-foreground text-[11px] tabular-nums"
                    >
                      {formatCompactAxis(chart.maxVal)}
                    </text>
                    <text
                      x="16"
                      y="156"
                      className="fill-muted-foreground text-[11px] tabular-nums"
                    >
                      {formatCompactAxis(chart.minVal)}
                    </text>

                    {chart.coords.length > 1 ? (
                      <polyline
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="text-primary"
                        points={chart.polyline}
                      />
                    ) : null}

                    {chart.coords.map((c) => (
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
                <figcaption className="sr-only">{trendSummary}</figcaption>
              </figure>
            )}

            <details className="rounded-lg border border-border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                {t("netWorthTableToggle")}
              </summary>
              <div className="overflow-x-auto border-t border-border">
                <table id={tableId} className="w-full text-start text-xs">
                  <caption className="sr-only">{t("netWorthTitle")}</caption>
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th
                        scope="col"
                        className="px-3 py-2 text-start font-medium"
                      >
                        {t("netWorthColMonth")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("netWorthColAssets")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("netWorthColCredit")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("netWorthColInvested")}
                      </th>
                      <th
                        scope="col"
                        className="px-3 py-2 text-end font-medium"
                      >
                        {t("netWorthColNetWorth")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {netWorth.points.map((pt) => (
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
  );
}
