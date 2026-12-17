"use client";

import { Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { ApiCelebrationsState } from "@/lib/api-types";
import { cn } from "@/lib/utils";

interface CelebrationBannerProps {
  celebrations: ApiCelebrationsState;
  onDismissed?: () => void;
}

export function CelebrationBanner({
  celebrations,
  onDismissed,
}: CelebrationBannerProps) {
  const t = useTranslations("celebrations");
  const [dismissedGoal, setDismissedGoal] = useState(false);
  const [dismissedStreak, setDismissedStreak] = useState(false);

  const goalMilestone =
    !dismissedGoal && celebrations.pendingGoalMilestone !== null
      ? celebrations.pendingGoalMilestone
      : null;
  const streakMilestone =
    goalMilestone === null &&
    !dismissedStreak &&
    celebrations.pendingStreakMilestone !== null
      ? celebrations.pendingStreakMilestone
      : null;

  if (goalMilestone === null && streakMilestone === null) {
    return null;
  }

  async function handleDismiss() {
    if (goalMilestone !== null) {
      setDismissedGoal(true);
      await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lastCelebratedGoalMilestone: goalMilestone }),
      }).catch(() => {});
      onDismissed?.();
      return;
    }

    if (streakMilestone !== null) {
      setDismissedStreak(true);
      await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lastCelebratedStreakMilestone: streakMilestone,
        }),
      }).catch(() => {});
      onDismissed?.();
    }
  }

  const isGoal = goalMilestone !== null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "celebration-card rounded-xl border px-4 py-3.5",
        isGoal
          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100"
          : "border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100",
      )}
    >
      {/* Decorative spark dots — purely visual, motion gated by prefers-reduced-motion */}
      <span
        aria-hidden="true"
        className={cn(
          "celebration-spark absolute end-14 top-2 size-1.5 rounded-full",
          isGoal ? "bg-emerald-500" : "bg-amber-500",
        )}
      />
      <span
        aria-hidden="true"
        className={cn(
          "celebration-spark absolute end-24 bottom-2 size-1 rounded-full [animation-delay:180ms]",
          isGoal ? "bg-teal-400" : "bg-orange-400",
        )}
      />

      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
              isGoal
                ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/20 text-amber-700 dark:text-amber-300",
            )}
          >
            <Sparkles className="size-4" />
          </div>
          <div className="space-y-0.5">
            <p className="text-sm font-semibold">
              {isGoal
                ? t("goalTitle", { percent: goalMilestone })
                : t("streakTitle", { weeks: streakMilestone! })}
            </p>
            <p className="text-xs opacity-85">
              {isGoal
                ? t("goalBody")
                : t("streakBody", { weeks: streakMilestone! })}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => void handleDismiss()}
          aria-label={t("dismiss")}
          className="size-8 shrink-0 text-current hover:bg-black/10 dark:hover:bg-white/10"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
