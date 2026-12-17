"use client";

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
import { useHideAmounts } from "@/components/hide-amounts-provider";
import { NameLengthCounter } from "@/components/name-length-counter";
import { useOfflineQueue } from "@/components/offline-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import { computeAffordCheck } from "@/domain/plan";
import type { ApiPlanSummary, ApiPotEntry } from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";
import { cn } from "@/lib/utils";

interface PlanOverviewSectionsProps {
  initialPlan: ApiPlanSummary;
}

export function PlanOverviewSections({
  initialPlan,
}: PlanOverviewSectionsProps) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tHome = useTranslations("home");
  const tInsights = useTranslations("insights");
  const tCommon = useTranslations("common");
  const { hideAmounts } = useHideAmounts();
  const { isOnline } = useOfflineQueue();
  const idPrefix = useId();
  const offlineNoteId = `${idPrefix}-offline-note`;

  const [plan, setPlan] = useState<ApiPlanSummary>(initialPlan);
  const abortRef = useRef<AbortController | null>(null);

  const currency = plan.homeCurrency;
  const digits = getCurrencyFractionDigits(currency);

  // Afford check state
  const [affordInput, setAffordInput] = useState("");

  // Minimum monthly saving state
  const [floorInput, setFloorInput] = useState(() =>
    minorUnitsToDecimalString(plan.minimumMonthlySavingMinor, digits),
  );
  const [savingFloor, setSavingFloor] = useState(false);
  const [floorSavedMsg, setFloorSavedMsg] = useState<string | null>(null);
  const [floorError, setFloorError] = useState<string | null>(null);

  // Pot add/withdraw/invest modal
  const [potModalKind, setPotModalKind] = useState<
    "manual" | "withdraw" | "invest" | null
  >(null);
  const [potAmountInput, setPotAmountInput] = useState("");
  const [potNote, setPotNote] = useState("");
  const [potSubmitting, setPotSubmitting] = useState(false);
  const [potError, setPotError] = useState<string | null>(null);

  // Goal modal
  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [goalName, setGoalName] = useState(plan.goal?.name ?? "");
  const [goalTargetInput, setGoalTargetInput] = useState(() =>
    plan.goal
      ? minorUnitsToDecimalString(plan.goal.targetAmountMinor, digits)
      : "",
  );
  const [goalTargetDate, setGoalTargetDate] = useState(
    plan.goal?.targetDate ?? "",
  );
  const [goalSubmitting, setGoalSubmitting] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);

  const reloadPlan = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/v1/plan", { signal: controller.signal });
      if (!res.ok || controller.signal.aborted) return;
      const data = (await res.json()) as ApiPlanSummary;
      if (controller.signal.aborted) return;
      setPlan(data);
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

  // Live afford check calculation (N2 + N4: unavailable when safe-to-spend or usualDailySpend is incomplete)
  const affordDaysLeft = Math.max(0, plan.daysUntilSalary ?? 0);
  const affordIncomplete =
    plan.incomplete || (affordDaysLeft > 0 && plan.usualDailySpendIncomplete);
  const affordMissingPairs = useMemo(() => {
    const set = new Set<string>(plan.missingRatePairs);
    if (affordDaysLeft > 0) {
      for (const pair of plan.usualDailySpendMissingRatePairs) {
        set.add(pair);
      }
    }
    return Array.from(set).sort();
  }, [plan.missingRatePairs, plan.usualDailySpendMissingRatePairs, affordDaysLeft]);

  const affordResult = useMemo(() => {
    if (affordIncomplete) return null;
    const minor = parseDecimalToMinorUnits(affordInput, currency);
    if (!minor || minor <= 0) return null;
    try {
      return computeAffordCheck({
        amountMinor: minor,
        safeToSpendMinor: plan.safeToSpendMinor,
        perDayMinor: plan.perDayMinor,
        daysLeft: affordDaysLeft,
        usualDailySpendMinor: plan.usualDailySpendMinor,
      });
    } catch {
      return null;
    }
  }, [affordInput, currency, plan, affordIncomplete, affordDaysLeft]);

  async function handleSaveFloor(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFloorError(null);
    setFloorSavedMsg(null);
    const minor = parseDecimalToMinorUnits(floorInput, currency);
    if (minor === null || minor < 0) {
      setFloorError(t("validationAmount"));
      return;
    }
    setSavingFloor(true);
    try {
      const res = await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minimumMonthlySavingMinor: minor }),
      });
      if (!res.ok) {
        setFloorError(tCommon("errorGeneric"));
        return;
      }
      setFloorSavedMsg(t("minSavingSaved"));
      notifyDataChanged();
      router.refresh();
    } catch {
      setFloorError(tCommon("errorGeneric"));
    } finally {
      setSavingFloor(false);
    }
  }

  async function handlePotSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!potModalKind) return;
    setPotError(null);
    const minor = parseDecimalToMinorUnits(potAmountInput, currency);
    if (!minor || minor <= 0) {
      setPotError(t("validationAmount"));
      return;
    }
    setPotSubmitting(true);
    try {
      const res = await fetch("/api/v1/pot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: potModalKind,
          amountMinor: minor,
          occurredOn: plan.todayIso,
          note: potNote.trim() || null,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "INSUFFICIENT_POT_BALANCE") {
          setPotError(
            potModalKind === "invest"
              ? t("potInvestInsufficientError")
              : t("potInsufficientError"),
          );
          return;
        }
        setPotError(tCommon("errorGeneric"));
        return;
      }
      setPotModalKind(null);
      setPotAmountInput("");
      setPotNote("");
      notifyDataChanged();
      router.refresh();
    } catch {
      setPotError(tCommon("errorGeneric"));
    } finally {
      setPotSubmitting(false);
    }
  }

  function openGoalModal() {
    setGoalName(plan.goal?.name ?? "");
    setGoalTargetInput(
      plan.goal
        ? minorUnitsToDecimalString(plan.goal.targetAmountMinor, digits)
        : "",
    );
    setGoalTargetDate(plan.goal?.targetDate ?? "");
    setGoalError(null);
    setGoalModalOpen(true);
  }

  async function handleGoalSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setGoalError(null);
    const trimmed = goalName.trim();
    const targetMinor = parseDecimalToMinorUnits(goalTargetInput, currency);
    if (!trimmed) {
      setGoalError(t("validationName"));
      return;
    }
    if (trimmed.length > 100) {
      setGoalError(tCommon("nameTooLong", { max: 100 }));
      return;
    }
    if (!targetMinor || targetMinor <= 0) {
      setGoalError(t("validationAmount"));
      return;
    }
    if (!goalTargetDate) {
      setGoalError(t("validationDate"));
      return;
    }

    setGoalSubmitting(true);
    try {
      const res = await fetch("/api/v1/goal", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmed,
          targetAmountMinor: targetMinor,
          targetDate: goalTargetDate,
        }),
      });
      if (!res.ok) {
        setGoalError(tCommon("errorGeneric"));
        return;
      }
      setGoalModalOpen(false);
      notifyDataChanged();
      router.refresh();
    } catch {
      setGoalError(tCommon("errorGeneric"));
    } finally {
      setGoalSubmitting(false);
    }
  }

  async function handleDeleteGoal() {
    setGoalSubmitting(true);
    setGoalError(null);
    try {
      const res = await fetch("/api/v1/goal", { method: "DELETE" });
      if (!res.ok) {
        setGoalError(tCommon("errorGeneric"));
        return;
      }
      setGoalModalOpen(false);
      notifyDataChanged();
      router.refresh();
    } catch {
      setGoalError(tCommon("errorGeneric"));
    } finally {
      setGoalSubmitting(false);
    }
  }

  const potKindLabel = (kind: ApiPotEntry["kind"]) => {
    switch (kind) {
      case "floor":
        return t("potEntryFloor");
      case "sweep":
        return t("potEntrySweep");
      case "manual":
        return t("potEntryManual");
      case "withdraw":
        return t("potEntryWithdraw");
      case "invest":
        return t("potEntryInvest");
    }
  };

  return (
    <div className="space-y-6">
      {/* Afford Check ("Can I afford it?") */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("affordTitle")}</CardTitle>
          <CardDescription>{t("affordDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-afford`}
              className="block text-sm font-medium"
            >
              {t("affordAmountLabel", { currency })}
            </label>
            <AmountInput
              id={`${idPrefix}-afford`}
              currency={currency}
              value={affordInput}
              onChange={(e) => setAffordInput(e.target.value)}
              placeholder="0.00"
              className="min-h-11 max-w-xs text-base"
            />
          </div>

          {affordIncomplete ? (
            <p
              role="status"
              className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
            >
              {t("affordIncompleteNotice", {
                pairs: affordMissingPairs.join(", "),
              })}
            </p>
          ) : affordResult ? (
            <div
              role="status"
              className={cn(
                "space-y-3 rounded-xl border px-4 py-3.5 text-sm",
                affordResult.verdict === "safe" &&
                  "border-border bg-muted/30 text-foreground",
                affordResult.verdict === "tight" &&
                  "border-amber-500/40 bg-amber-500/10 text-foreground",
                affordResult.verdict === "short" &&
                  "border-destructive/40 bg-destructive/10 text-foreground",
              )}
            >
              <div className="space-y-0.5">
                <p
                  className={cn(
                    "font-semibold",
                    affordResult.verdict === "tight" &&
                      "text-amber-700 dark:text-amber-400",
                    affordResult.verdict === "short" && "text-destructive",
                  )}
                >
                  {affordResult.verdict === "safe"
                    ? t("affordSafe")
                    : affordResult.verdict === "tight"
                      ? t("affordTight")
                      : t("affordShort")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {affordResult.verdict === "safe"
                    ? t("affordSafeExplanation")
                    : affordResult.verdict === "tight"
                      ? t.rich("affordTightExplanation", {
                          shortfall: () => (
                            <Amount
                              minorUnits={Math.abs(
                                affordResult.projectedLowestMinor,
                              )}
                              currency={currency}
                            />
                          ),
                        })
                      : t("affordShortExplanation")}
                </p>
              </div>

              <dl className="divide-y divide-border/70 border-t border-border/70 pt-1 text-xs">
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-muted-foreground">
                    {t("affordLineSafeNow")}
                  </dt>
                  <dd className="shrink-0 font-medium text-foreground">
                    <Amount
                      minorUnits={affordResult.safeToSpendMinor}
                      currency={currency}
                    />
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-muted-foreground">
                    {t("affordLinePurchase")}
                  </dt>
                  <dd className="shrink-0 font-medium text-foreground">
                    −{" "}
                    <Amount
                      minorUnits={affordResult.purchaseMinor}
                      currency={currency}
                    />
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="min-w-0 text-muted-foreground">
                    {t.rich(
                      affordResult.usedDailyAllowanceFallback
                        ? "affordLineDailyAllowance"
                        : "affordLineUsualSpend",
                      {
                        daily: () => (
                          <Amount
                            minorUnits={affordResult.dailySpendUsedMinor}
                            currency={currency}
                          />
                        ),
                        days: affordResult.daysLeft,
                      },
                    )}
                  </dt>
                  <dd className="shrink-0 font-medium text-foreground">
                    −{" "}
                    <Amount
                      minorUnits={affordResult.usualSpendingUntilSalaryMinor}
                      currency={currency}
                    />
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 pt-2 text-sm font-semibold">
                  <dt>{t("affordLineProjectedLowest")}</dt>
                  <dd
                    className={cn(
                      "shrink-0",
                      affordResult.projectedLowestMinor < 0 &&
                        "text-destructive",
                    )}
                  >
                    <Amount
                      minorUnits={affordResult.projectedLowestMinor}
                      currency={currency}
                    />
                  </dd>
                </div>
              </dl>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Savings Pot */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">{t("potTitle")}</CardTitle>
            <CardDescription>
              {t("potDescription")}
              {!isOnline ? (
                <span id={offlineNoteId} className="mt-1 block text-xs">
                  {tHome("offlineActionDisabled")}
                </span>
              ) : null}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isOnline}
              aria-describedby={!isOnline ? offlineNoteId : undefined}
              onClick={() => {
                setPotError(null);
                setPotAmountInput("");
                setPotNote("");
                setPotModalKind("manual");
              }}
            >
              {t("potAddButton")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isOnline}
              aria-describedby={!isOnline ? offlineNoteId : undefined}
              onClick={() => {
                setPotError(null);
                setPotAmountInput("");
                setPotNote("");
                setPotModalKind("withdraw");
              }}
            >
              {t("potWithdrawButton")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isOnline}
              aria-describedby={!isOnline ? offlineNoteId : undefined}
              onClick={() => {
                setPotError(null);
                setPotAmountInput("");
                setPotNote("");
                setPotModalKind("invest");
              }}
            >
              {t("potInvestButton")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="text-3xl font-semibold tracking-tight">
              <Amount minorUnits={plan.pot.balanceMinor} currency={currency} />
            </div>
            {plan.pot.investedTotalMinor > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("potInvestedTotalLabel")}:{" "}
                <span className="font-semibold text-foreground">
                  <Amount
                    minorUnits={plan.pot.investedTotalMinor}
                    currency={currency}
                  />
                </span>
              </p>
            ) : null}
          </div>

          {plan.pot.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("potEmpty")}</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {plan.pot.entries.slice(0, 6).map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {potKindLabel(entry.kind)}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {entry.occurredOn}
                      {entry.note ? ` · ${entry.note}` : ""}
                    </p>
                  </div>
                  <div className="shrink-0 font-semibold">
                    {entry.amountMinor > 0 ? "+" : ""}
                    <Amount minorUnits={entry.amountMinor} currency={currency} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Goal */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">{t("goalTitle")}</CardTitle>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={openGoalModal}
          >
            {plan.goal ? t("goalEditButton") : t("goalAddButton")}
          </Button>
        </CardHeader>
        <CardContent>
          {!plan.goal ? (
            <p className="text-sm text-muted-foreground">{t("goalEmpty")}</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-base font-semibold text-foreground">
                  {plan.goal.name}
                </p>
                <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                  {plan.goal.status === "on_track"
                    ? t("goalOnTrack")
                    : t("goalBehind")}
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
                    style={{ inlineSize: `${plan.goal.progressPercent}%` }}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  <Amount
                    minorUnits={plan.goal.progressMinor}
                    currency={currency}
                  />{" "}
                  /{" "}
                  <Amount
                    minorUnits={plan.goal.targetAmountMinor}
                    currency={currency}
                  />{" "}
                  (
                  {hideAmounts
                    ? tInsights("hiddenProgressPlaceholder")
                    : t("goalProgressSummary", {
                        percent: plan.goal.progressPercent,
                      })}
                  )
                </span>
                <span>
                  {plan.goal.projectedFinishDate
                    ? t("goalProjectedDate", {
                        date: plan.goal.projectedFinishDate,
                      })
                    : plan.goal.targetDate}
                </span>
              </div>

              {plan.goal.investedTotalMinor > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("goalSavedPart")}:{" "}
                  <Amount
                    minorUnits={plan.goal.potBalanceMinor}
                    currency={currency}
                  />{" "}
                  · {t("goalInvestedPart")}:{" "}
                  <Amount
                    minorUnits={plan.goal.investedTotalMinor}
                    currency={currency}
                  />
                </p>
              ) : null}

              {!plan.goal.projectedFinishDate && plan.goal.remainingMinor > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("goalNoPositiveGrowth")}
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Minimum monthly saving */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("minSavingTitle")}</CardTitle>
          <CardDescription>{t("minSavingDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleSaveFloor}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <label
                htmlFor={`${idPrefix}-floor`}
                className="block text-sm font-medium"
              >
                {t("minSavingLabel", { currency })}
              </label>
              <AmountInput
                id={`${idPrefix}-floor`}
                currency={currency}
                value={floorInput}
                onChange={(e) => setFloorInput(e.target.value)}
                className="min-h-11 max-w-xs text-base"
              />
            </div>
            <Button type="submit" disabled={savingFloor} className="min-h-11">
              {savingFloor ? tCommon("saving") : tCommon("save")}
            </Button>
          </form>
          {floorSavedMsg ? (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {floorSavedMsg}
            </p>
          ) : null}
          {floorError ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {floorError}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* Pot Add / Withdraw Modal */}
      <ModalDialog
        open={potModalKind !== null}
        onClose={() => setPotModalKind(null)}
        title={
          potModalKind === "withdraw"
            ? t("potModalWithdrawTitle")
            : potModalKind === "invest"
              ? t("potModalInvestTitle")
              : t("potModalAddTitle")
        }
      >
        <form onSubmit={handlePotSubmit} className="space-y-4">
          {potModalKind === "invest" ? (
            <p className="text-xs text-muted-foreground">
              {t("potInvestHelp")}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-pot-amt`}
              className="block text-sm font-medium"
            >
              {t("affordAmountLabel", { currency })}
            </label>
            <AmountInput
              id={`${idPrefix}-pot-amt`}
              currency={currency}
              required
              value={potAmountInput}
              onChange={(e) => setPotAmountInput(e.target.value)}
              className="min-h-11 text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-pot-note`}
              className="block text-sm font-medium"
            >
              {t("confirmNoteLabel")}
            </label>
            <Input
              id={`${idPrefix}-pot-note`}
              type="text"
              maxLength={300}
              value={potNote}
              onChange={(e) => setPotNote(e.target.value)}
              placeholder={t("potNotePlaceholder")}
              className="min-h-11 text-base"
            />
          </div>
          {potError ? (
            <p role="alert" className="text-sm text-destructive">
              {potError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPotModalKind(null)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={potSubmitting}>
              {potSubmitting ? tCommon("saving") : tCommon("save")}
            </Button>
          </div>
        </form>
      </ModalDialog>

      {/* Goal Editor Modal */}
      <ModalDialog
        open={goalModalOpen}
        onClose={() => setGoalModalOpen(false)}
        title={plan.goal ? t("goalEditButton") : t("goalAddButton")}
      >
        <form onSubmit={handleGoalSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-goal-name`}
              className="block text-sm font-medium"
            >
              {t("goalNameLabel")}
            </label>
            <Input
              id={`${idPrefix}-goal-name`}
              type="text"
              required
              value={goalName}
              aria-invalid={goalName.trim().length > 100 ? "true" : undefined}
              aria-describedby={
                goalName.trim().length > 100
                  ? `${idPrefix}-goal-name-err`
                  : undefined
              }
              onChange={(e) => setGoalName(e.target.value)}
              placeholder={t("goalNamePlaceholder")}
              className="min-h-11 text-base"
            />
            <NameLengthCounter
              value={goalName}
              max={100}
              errorId={`${idPrefix}-goal-name-err`}
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-goal-amt`}
              className="block text-sm font-medium"
            >
              {t("goalTargetAmountLabel", { currency })}
            </label>
            <AmountInput
              id={`${idPrefix}-goal-amt`}
              currency={currency}
              required
              value={goalTargetInput}
              onChange={(e) => setGoalTargetInput(e.target.value)}
              className="min-h-11 text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-goal-date`}
              className="block text-sm font-medium"
            >
              {t("goalTargetDateLabel")}
            </label>
            <Input
              id={`${idPrefix}-goal-date`}
              type="date"
              required
              value={goalTargetDate}
              onChange={(e) => setGoalTargetDate(e.target.value)}
              className="min-h-11 text-base"
            />
          </div>
          {goalError ? (
            <p role="alert" className="text-sm text-destructive">
              {goalError}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2 pt-2">
            {plan.goal ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={goalSubmitting}
                onClick={() => void handleDeleteGoal()}
              >
                {t("goalRemoveButton")}
              </Button>
            ) : (
              <div />
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setGoalModalOpen(false)}
              >
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={goalSubmitting}>
                {goalSubmitting ? tCommon("saving") : tCommon("save")}
              </Button>
            </div>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
