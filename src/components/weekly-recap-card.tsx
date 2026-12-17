"use client";

import { Flame, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Amount } from "@/components/amount";
import { useHideAmounts } from "@/components/hide-amounts-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { StreakSummary, WeeklyRecapSummary } from "@/domain/insights";

interface WeeklyRecapCardProps {
  recap: WeeklyRecapSummary;
  streak: StreakSummary;
  homeCurrency: string;
  dismissible?: boolean;
  onDismissed?: () => void;
}

export function WeeklyRecapCard({
  recap,
  streak,
  homeCurrency,
  dismissible = false,
  onDismissed,
}: WeeklyRecapCardProps) {
  const t = useTranslations("insights");
  const { hideAmounts } = useHideAmounts();
  const [dismissed, setDismissed] = useState(false);

  if (dismissible && dismissed) {
    return null;
  }

  async function handleDismiss() {
    setDismissed(true);
    await fetch("/api/v1/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dismissedRecapWeek: recap.weekKey }),
    }).catch(() => {});
    onDismissed?.();
  }

  const renderInsight = () => {
    if (recap.incomplete || recap.insight === null) {
      return t("recapInsightIncomplete", {
        pairs: recap.missingRatePairs.join(", "),
      });
    }
    if (
      hideAmounts &&
      recap.insight.kind !== "no_activity" &&
      recap.insight.kind !== "no_spending" &&
      recap.insight.kind !== "steady"
    ) {
      return t("hiddenRecapPlaceholder");
    }
    switch (recap.insight.kind) {
      case "no_activity":
        return t("recapInsightNoActivity");
      case "no_spending":
        return t("recapInsightNoSpending");
      case "untracked_high":
        return t("recapInsightUntrackedHigh", {
          percent: recap.insight.untrackedPercent,
        });
      case "category_increase": {
        const delta = recap.insight.deltaMinor;
        return t.rich("recapInsightCategoryIncrease", {
          category: recap.insight.categoryName,
          amount: () => <Amount minorUnits={delta} currency={homeCurrency} />,
        });
      }
      case "spending_lower": {
        const diff = recap.insight.savedDiffMinor;
        return t.rich("recapInsightSpendingLower", {
          amount: () => <Amount minorUnits={diff} currency={homeCurrency} />,
        });
      }
      case "saved_this_week": {
        const saved = recap.insight.savedMinor;
        return t.rich("recapInsightSaved", {
          amount: () => <Amount minorUnits={saved} currency={homeCurrency} />,
        });
      }
      case "steady":
      default:
        return t("recapInsightSteady");
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="space-y-1">
          <CardTitle className="text-base">{t("recapTitle")}</CardTitle>
          <CardDescription>
            {t("recapRange", { from: recap.weekStart, to: recap.weekEnd })}
          </CardDescription>
        </div>
        {dismissible ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleDismiss()}
            className="gap-1.5 text-xs text-muted-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
            <span>{t("recapDismiss")}</span>
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-xs text-muted-foreground">
              {t("recapSpentLabel")}
            </p>
            <p className="mt-1 text-lg font-semibold">
              <Amount
                minorUnits={recap.spentThisWeekMinor}
                currency={homeCurrency}
              />
            </p>
            {recap.previousWeekComparison === "unavailable" ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("recapComparisonUnavailable")}
              </p>
            ) : !recap.incomplete &&
            recap.previousWeekComparison === "comparable" ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t.rich("recapVsLastWeek", {
                  amount: () => (
                    <Amount
                      minorUnits={recap.spentPreviousWeekMinor}
                      currency={homeCurrency}
                    />
                  ),
                })}
              </p>
            ) : !recap.incomplete &&
              recap.previousWeekComparison === "no_same_days_spend" ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("recapNoSpendingSameDays")}
              </p>
            ) : null}
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-xs text-muted-foreground">
              {t("recapSavedLabel")}
            </p>
            <p className="mt-1 text-lg font-semibold">
              <Amount
                minorUnits={recap.savedThisWeekMinor}
                currency={homeCurrency}
              />
            </p>
            {recap.goalMovementDays !== null && !hideAmounts ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {recap.goalMovementDays > 0
                  ? t("recapGoalMovedEarlier", { days: recap.goalMovementDays })
                  : recap.goalMovementDays < 0
                    ? t("recapGoalMovedLater", {
                        days: -recap.goalMovementDays,
                      })
                    : t("recapGoalUnchanged")}
              </p>
            ) : null}
          </div>

          <div className="col-span-2 rounded-lg border border-border bg-muted/30 p-3 sm:col-span-1">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Flame className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t("recapStreakLabel", { weeks: streak.currentWeeks })}</span>
            </div>
            {!streak.hasActivityThisWeek ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("recapStreakWaiting")}
              </p>
            ) : null}
          </div>
        </div>

        <p className="rounded-lg bg-muted/40 px-3.5 py-2.5 text-sm text-foreground">
          {renderInsight()}
        </p>
      </CardContent>
    </Card>
  );
}
