"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, type FormEvent } from "react";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { AccountType } from "@/domain/accounts";
import { addCalendarDays } from "@/domain/dates";
import { parseDecimalToMinorUnits } from "@/domain/money";
import { notifyDataChanged } from "@/lib/events";

interface OnboardingWizardProps {
  homeCurrency: string;
  activeCurrencies: string[];
  todayIso: string;
}

interface AccountDraft {
  key: string;
  name: string;
  type: AccountType;
  currency: string;
  balanceInput: string;
}

export function OnboardingWizard({
  homeCurrency,
  activeCurrencies,
  todayIso,
}: OnboardingWizardProps) {
  const router = useRouter();
  const t = useTranslations("onboarding");
  const tAccounts = useTranslations("accounts");
  const tPlan = useTranslations("plan");
  const tCommon = useTranslations("common");
  const idPrefix = useId();
  const stepHeadingRef = useRef<HTMLDivElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);

  // U2: Default account names come from messages.
  const [accounts, setAccounts] = useState<AccountDraft[]>(() => [
    {
      key: "default-debit",
      name: t("defaultAccountBank"),
      type: "debit",
      currency: homeCurrency,
      balanceInput: "0",
    },
    {
      key: "default-cash",
      name: t("defaultAccountCash"),
      type: "cash",
      currency: homeCurrency,
      balanceInput: "0",
    },
  ]);

  // Step 2: Salary
  const [salaryName, setSalaryName] = useState(() => t("salaryDefaultName"));
  const [salaryCurrency, setSalaryCurrency] = useState(homeCurrency);
  const [salaryAmountInput, setSalaryAmountInput] = useState("");
  const [salaryDay, setSalaryDay] = useState("25");
  const [receivingIndex, setReceivingIndex] = useState(0);

  // Step 3: Minimum monthly saving & optional goal
  const [minSavingInput, setMinSavingInput] = useState("0");
  const [includeGoal, setIncludeGoal] = useState(false);
  const [goalName, setGoalName] = useState("");
  const [goalTargetInput, setGoalTargetInput] = useState("");
  const [goalTargetDate, setGoalTargetDate] = useState(() =>
    addCalendarDays(todayIso, 365),
  );

  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  function clearFieldError(fieldId: string) {
    setFieldErrors((prev) => {
      if (!(fieldId in prev)) return prev;
      const next = { ...prev };
      delete next[fieldId];
      return next;
    });
  }

  function focusField(fieldId: string) {
    requestAnimationFrame(() => {
      document.getElementById(fieldId)?.focus();
    });
  }

  function goToStep(nextStep: 1 | 2 | 3) {
    setError(null);
    setFieldErrors({});
    setStep(nextStep);
    requestAnimationFrame(() => {
      stepHeadingRef.current?.focus();
    });
  }

  function validateStep1(): boolean {
    const nextErrors: Record<string, string> = {};
    let firstInvalidId: string | null = null;
    const record = (fieldId: string, msg: string) => {
      if (!nextErrors[fieldId]) nextErrors[fieldId] = msg;
      if (!firstInvalidId) firstInvalidId = fieldId;
    };

    if (accounts.length === 0) {
      setError(t("validationAccounts"));
      return false;
    }

    for (let idx = 0; idx < accounts.length; idx++) {
      const acc = accounts[idx];
      const nameId = `${idPrefix}-acc-name-${idx}`;
      const balId = `${idPrefix}-acc-bal-${idx}`;
      if (!acc.name.trim()) {
        record(nameId, t("validationAccountName"));
      }
      const minor = parseDecimalToMinorUnits(acc.balanceInput, acc.currency);
      if (minor === null) {
        record(balId, t("validationAccountBalance"));
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (firstInvalidId) focusField(firstInvalidId);
      return false;
    }
    setFieldErrors({});
    return true;
  }

  function validateStep2(): boolean {
    const nextErrors: Record<string, string> = {};
    let firstInvalidId: string | null = null;
    const record = (fieldId: string, msg: string) => {
      if (!nextErrors[fieldId]) nextErrors[fieldId] = msg;
      if (!firstInvalidId) firstInvalidId = fieldId;
    };

    const amtId = `${idPrefix}-sal-amt`;
    const dayId = `${idPrefix}-sal-day`;
    const minor = parseDecimalToMinorUnits(salaryAmountInput, salaryCurrency);
    const dayNum = Number(salaryDay);

    if (!minor || minor <= 0) {
      record(amtId, t("validationSalaryAmount"));
    }
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
      record(dayId, t("validationSalaryDay"));
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (firstInvalidId) focusField(firstInvalidId);
      return false;
    }
    setFieldErrors({});
    return true;
  }

  async function handleFinish(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const nextErrors: Record<string, string> = {};
    let firstInvalidId: string | null = null;
    const record = (fieldId: string, msg: string) => {
      if (!nextErrors[fieldId]) nextErrors[fieldId] = msg;
      if (!firstInvalidId) firstInvalidId = fieldId;
    };

    const minSaveId = `${idPrefix}-min-save`;
    const minSavingMinor = parseDecimalToMinorUnits(
      minSavingInput || "0",
      homeCurrency,
    );
    if (minSavingMinor === null || minSavingMinor < 0) {
      record(minSaveId, t("validationMinSaving"));
    }

    let goalPayload: {
      name: string;
      targetAmountMinor: number;
      targetDate: string;
    } | null = null;

    if (includeGoal) {
      const goalNameId = `${idPrefix}-goal-name`;
      const goalAmtId = `${idPrefix}-goal-amt`;
      const goalDateId = `${idPrefix}-goal-date`;
      const targetMinor = parseDecimalToMinorUnits(
        goalTargetInput,
        homeCurrency,
      );
      if (!goalName.trim()) {
        record(goalNameId, t("validationGoalName"));
      }
      if (!targetMinor || targetMinor <= 0) {
        record(goalAmtId, t("validationGoalAmount"));
      }
      if (!goalTargetDate) {
        record(goalDateId, t("validationGoalDate"));
      }
      if (goalName.trim() && targetMinor && targetMinor > 0 && goalTargetDate) {
        goalPayload = {
          name: goalName.trim(),
          targetAmountMinor: targetMinor,
          targetDate: goalTargetDate,
        };
      }
    }

    if (Object.keys(nextErrors).length > 0 || minSavingMinor === null) {
      setFieldErrors(nextErrors);
      if (firstInvalidId) focusField(firstInvalidId);
      return;
    }

    setFieldErrors({});

    const accountsPayload = accounts.map((acc) => ({
      name: acc.name.trim(),
      type: acc.type,
      currency: acc.currency,
      openingBalanceMinor:
        parseDecimalToMinorUnits(acc.balanceInput, acc.currency) ?? 0,
    }));

    const salaryAmountMinor =
      parseDecimalToMinorUnits(salaryAmountInput, salaryCurrency) ?? 0;
    const safeReceivingIdx = Math.min(
      Math.max(0, receivingIndex),
      accountsPayload.length - 1,
    );

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accounts: accountsPayload,
          salary: {
            name: salaryName.trim() || t("salaryDefaultName"),
            amountMinor: salaryAmountMinor,
            currency: salaryCurrency,
            usualDay: Number(salaryDay),
            receivingAccountIndex: safeReceivingIdx,
          },
          minimumMonthlySavingMinor: minSavingMinor,
          goal: goalPayload,
        }),
      });

      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }

      notifyDataChanged();
      router.push("/");
      router.refresh();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          {t("stepOf", { step })}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {/* Step 1: Accounts */}
      {step === 1 ? (
        <Card>
          <CardHeader>
            <div ref={stepHeadingRef} tabIndex={-1}>
              <CardTitle className="text-lg">{t("step1Title")}</CardTitle>
            </div>
            <CardDescription>{t("step1Description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {accounts.map((acc, idx) => {
              const nameId = `${idPrefix}-acc-name-${idx}`;
              const nameErrId = `${nameId}-err`;
              const balId = `${idPrefix}-acc-bal-${idx}`;
              const balErrId = `${balId}-err`;
              const nameErr = fieldErrors[nameId];
              const balErr = fieldErrors[balId];

              return (
                <div
                  key={acc.key}
                  className="space-y-3 rounded-xl border border-border bg-muted/20 p-4"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={nameId}
                        className="block text-xs font-medium"
                      >
                        {tAccounts("nameLabel")}
                      </label>
                      <Input
                        id={nameId}
                        type="text"
                        required
                        maxLength={100}
                        value={acc.name}
                        aria-invalid={nameErr ? "true" : "false"}
                        aria-describedby={nameErr ? nameErrId : undefined}
                        onChange={(e) => {
                          setAccounts((prev) =>
                            prev.map((item) =>
                              item.key === acc.key
                                ? { ...item, name: e.target.value }
                                : item,
                            ),
                          );
                          clearFieldError(nameId);
                        }}
                        className="min-h-11 text-base"
                      />
                      {nameErr ? (
                        <p id={nameErrId} className="text-xs text-destructive">
                          {nameErr}
                        </p>
                      ) : null}
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-acc-type-${idx}`}
                        className="block text-xs font-medium"
                      >
                        {tAccounts("typeLabel")}
                      </label>
                      <select
                        id={`${idPrefix}-acc-type-${idx}`}
                        value={acc.type}
                        onChange={(e) =>
                          setAccounts((prev) =>
                            prev.map((item) =>
                              item.key === acc.key
                                ? {
                                    ...item,
                                    type: e.target.value as AccountType,
                                  }
                                : item,
                            ),
                          )
                        }
                        className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
                      >
                        <option value="debit">{tAccounts("typeDebit")}</option>
                        <option value="cash">{tAccounts("typeCash")}</option>
                        <option value="credit">
                          {tAccounts("typeCredit")}
                        </option>
                        <option value="wallet">
                          {tAccounts("typeWallet")}
                        </option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-28 space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-acc-curr-${idx}`}
                        className="block text-xs font-medium"
                      >
                        {tAccounts("currencyLabel")}
                      </label>
                      <select
                        id={`${idPrefix}-acc-curr-${idx}`}
                        value={acc.currency}
                        onChange={(e) =>
                          setAccounts((prev) =>
                            prev.map((item) =>
                              item.key === acc.key
                                ? { ...item, currency: e.target.value }
                                : item,
                            ),
                          )
                        }
                        className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-base uppercase text-foreground"
                      >
                        {activeCurrencies.map((code) => (
                          <option key={code} value={code}>
                            {code}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <label
                        htmlFor={balId}
                        className="block text-xs font-medium"
                      >
                        {acc.type === "credit"
                          ? tAccounts("openingBalanceCreditLabel")
                          : tAccounts("openingBalanceLabel")}
                      </label>
                      <AmountInput
                        id={balId}
                        currency={acc.currency}
                        value={acc.balanceInput}
                        aria-invalid={balErr ? "true" : "false"}
                        aria-describedby={balErr ? balErrId : undefined}
                        onChange={(e) => {
                          setAccounts((prev) =>
                            prev.map((item) =>
                              item.key === acc.key
                                ? { ...item, balanceInput: e.target.value }
                                : item,
                            ),
                          );
                          clearFieldError(balId);
                        }}
                        className="min-h-11 text-base"
                      />
                      {balErr ? (
                        <p id={balErrId} className="text-xs text-destructive">
                          {balErr}
                        </p>
                      ) : null}
                    </div>

                    {accounts.length > 1 ? (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t("removeAccount")}
                        onClick={() =>
                          setAccounts((prev) =>
                            prev.filter((item) => item.key !== acc.key),
                          )
                        }
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() =>
                setAccounts((prev) => [
                  ...prev,
                  {
                    key: crypto.randomUUID(),
                    name: "",
                    type: "credit",
                    currency: homeCurrency,
                    balanceInput: "0",
                  },
                ])
              }
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>{t("addAccount")}</span>
            </Button>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex justify-end pt-2">
              <Button
                type="button"
                onClick={() => {
                  if (validateStep1()) goToStep(2);
                }}
              >
                {t("next")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 2: Expected Salary */}
      {step === 2 ? (
        <Card>
          <CardHeader>
            <div ref={stepHeadingRef} tabIndex={-1}>
              <CardTitle className="text-lg">{t("step2Title")}</CardTitle>
            </div>
            <CardDescription>{t("step2Description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-sal-name`}
                className="block text-sm font-medium"
              >
                {t("salaryNameLabel")}
              </label>
              <Input
                id={`${idPrefix}-sal-name`}
                type="text"
                maxLength={100}
                value={salaryName}
                onChange={(e) => setSalaryName(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-sal-curr`}
                  className="block text-sm font-medium"
                >
                  {t("salaryCurrencyLabel")}
                </label>
                <select
                  id={`${idPrefix}-sal-curr`}
                  value={salaryCurrency}
                  onChange={(e) => setSalaryCurrency(e.target.value)}
                  className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-base uppercase text-foreground"
                >
                  {activeCurrencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-sal-amt`}
                  className="block text-sm font-medium"
                >
                  {t("salaryAmountLabel")}
                </label>
                <AmountInput
                  id={`${idPrefix}-sal-amt`}
                  currency={salaryCurrency}
                  required
                  value={salaryAmountInput}
                  aria-invalid={
                    fieldErrors[`${idPrefix}-sal-amt`] ? "true" : "false"
                  }
                  aria-describedby={
                    fieldErrors[`${idPrefix}-sal-amt`]
                      ? `${idPrefix}-sal-amt-err`
                      : undefined
                  }
                  onChange={(e) => {
                    setSalaryAmountInput(e.target.value);
                    clearFieldError(`${idPrefix}-sal-amt`);
                  }}
                  placeholder="0.00"
                  className="min-h-11 text-base"
                />
                {fieldErrors[`${idPrefix}-sal-amt`] ? (
                  <p
                    id={`${idPrefix}-sal-amt-err`}
                    className="text-xs text-destructive"
                  >
                    {fieldErrors[`${idPrefix}-sal-amt`]}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-sal-day`}
                  className="block text-sm font-medium"
                >
                  {t("salaryDayLabel")}
                </label>
                <Input
                  id={`${idPrefix}-sal-day`}
                  type="text"
                  inputMode="numeric"
                  value={salaryDay}
                  aria-invalid={
                    fieldErrors[`${idPrefix}-sal-day`] ? "true" : "false"
                  }
                  aria-describedby={
                    fieldErrors[`${idPrefix}-sal-day`]
                      ? `${idPrefix}-sal-day-err`
                      : undefined
                  }
                  onChange={(e) => {
                    setSalaryDay(e.target.value);
                    clearFieldError(`${idPrefix}-sal-day`);
                  }}
                  className="min-h-11 text-base"
                />
                {fieldErrors[`${idPrefix}-sal-day`] ? (
                  <p
                    id={`${idPrefix}-sal-day-err`}
                    className="text-xs text-destructive"
                  >
                    {fieldErrors[`${idPrefix}-sal-day`]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-sal-acc`}
                  className="block text-sm font-medium"
                >
                  {t("salaryAccountLabel")}
                </label>
                <select
                  id={`${idPrefix}-sal-acc`}
                  value={Math.min(receivingIndex, accounts.length - 1)}
                  onChange={(e) => setReceivingIndex(Number(e.target.value))}
                  className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
                >
                  {accounts.map((acc, idx) => (
                    <option key={acc.key} value={idx}>
                      {acc.name || `Account ${idx + 1}`} ({acc.currency})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => goToStep(1)}
              >
                {t("back")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  if (validateStep2()) goToStep(3);
                }}
              >
                {t("next")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Step 3: Minimum monthly saving + optional Goal */}
      {step === 3 ? (
        <Card>
          <CardHeader>
            <div ref={stepHeadingRef} tabIndex={-1}>
              <CardTitle className="text-lg">{t("step3Title")}</CardTitle>
            </div>
            <CardDescription>{t("step3Description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleFinish} noValidate className="space-y-5">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-min-save`}
                  className="block text-sm font-medium"
                >
                  {t("minSavingLabel", { currency: homeCurrency })}
                </label>
                <AmountInput
                  id={`${idPrefix}-min-save`}
                  currency={homeCurrency}
                  value={minSavingInput}
                  aria-invalid={
                    fieldErrors[`${idPrefix}-min-save`] ? "true" : "false"
                  }
                  aria-describedby={
                    fieldErrors[`${idPrefix}-min-save`]
                      ? `${idPrefix}-min-save-err`
                      : undefined
                  }
                  onChange={(e) => {
                    setMinSavingInput(e.target.value);
                    clearFieldError(`${idPrefix}-min-save`);
                  }}
                  className="min-h-11 text-base"
                />
                {fieldErrors[`${idPrefix}-min-save`] ? (
                  <p
                    id={`${idPrefix}-min-save-err`}
                    className="text-xs text-destructive"
                  >
                    {fieldErrors[`${idPrefix}-min-save`]}
                  </p>
                ) : null}
              </div>

              <div className="flex items-center gap-2.5">
                <input
                  id={`${idPrefix}-inc-goal`}
                  type="checkbox"
                  checked={includeGoal}
                  onChange={(e) => setIncludeGoal(e.target.checked)}
                  className="size-4 rounded border-input accent-primary"
                />
                <label htmlFor={`${idPrefix}-inc-goal`} className="text-sm">
                  {t("includeGoalLabel")}
                </label>
              </div>

              {includeGoal ? (
                <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-goal-name`}
                      className="block text-sm font-medium"
                    >
                      {tPlan("goalNameLabel")}
                    </label>
                    <Input
                      id={`${idPrefix}-goal-name`}
                      type="text"
                      required
                      maxLength={100}
                      value={goalName}
                      aria-invalid={
                        fieldErrors[`${idPrefix}-goal-name`] ? "true" : "false"
                      }
                      aria-describedby={
                        fieldErrors[`${idPrefix}-goal-name`]
                          ? `${idPrefix}-goal-name-err`
                          : undefined
                      }
                      onChange={(e) => {
                        setGoalName(e.target.value);
                        clearFieldError(`${idPrefix}-goal-name`);
                      }}
                      placeholder={tPlan("goalNamePlaceholder")}
                      className="min-h-11 text-base"
                    />
                    {fieldErrors[`${idPrefix}-goal-name`] ? (
                      <p
                        id={`${idPrefix}-goal-name-err`}
                        className="text-xs text-destructive"
                      >
                        {fieldErrors[`${idPrefix}-goal-name`]}
                      </p>
                    ) : null}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-goal-amt`}
                        className="block text-sm font-medium"
                      >
                        {tPlan("goalTargetAmountLabel", {
                          currency: homeCurrency,
                        })}
                      </label>
                      <AmountInput
                        id={`${idPrefix}-goal-amt`}
                        currency={homeCurrency}
                        required
                        value={goalTargetInput}
                        aria-invalid={
                          fieldErrors[`${idPrefix}-goal-amt`] ? "true" : "false"
                        }
                        aria-describedby={
                          fieldErrors[`${idPrefix}-goal-amt`]
                            ? `${idPrefix}-goal-amt-err`
                            : undefined
                        }
                        onChange={(e) => {
                          setGoalTargetInput(e.target.value);
                          clearFieldError(`${idPrefix}-goal-amt`);
                        }}
                        className="min-h-11 text-base"
                      />
                      {fieldErrors[`${idPrefix}-goal-amt`] ? (
                        <p
                          id={`${idPrefix}-goal-amt-err`}
                          className="text-xs text-destructive"
                        >
                          {fieldErrors[`${idPrefix}-goal-amt`]}
                        </p>
                      ) : null}
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-goal-date`}
                        className="block text-sm font-medium"
                      >
                        {tPlan("goalTargetDateLabel")}
                      </label>
                      <Input
                        id={`${idPrefix}-goal-date`}
                        type="date"
                        required
                        value={goalTargetDate}
                        aria-invalid={
                          fieldErrors[`${idPrefix}-goal-date`]
                            ? "true"
                            : "false"
                        }
                        aria-describedby={
                          fieldErrors[`${idPrefix}-goal-date`]
                            ? `${idPrefix}-goal-date-err`
                            : undefined
                        }
                        onChange={(e) => {
                          setGoalTargetDate(e.target.value);
                          clearFieldError(`${idPrefix}-goal-date`);
                        }}
                        className="min-h-11 text-base"
                      />
                      {fieldErrors[`${idPrefix}-goal-date`] ? (
                        <p
                          id={`${idPrefix}-goal-date-err`}
                          className="text-xs text-destructive"
                        >
                          {fieldErrors[`${idPrefix}-goal-date`]}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}

              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}

              <div className="flex justify-between gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => goToStep(2)}
                >
                  {t("back")}
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? t("finishing") : t("finish")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
