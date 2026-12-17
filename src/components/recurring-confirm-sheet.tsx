"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState, type FormEvent } from "react";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { usePairedAmounts } from "@/components/use-paired-amounts";
import type {
  ApiAccountOption,
  ApiPaydayPlan,
  ApiRate,
  ApiUpcomingItem,
} from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface RecurringConfirmSheetProps {
  item: ApiUpcomingItem | null;
  accounts: ApiAccountOption[];
  rates: ApiRate[];
  homeCurrency: string;
  todayIso: string;
  onClose: () => void;
  onCompleted?: () => void;
  onPaydayPlan?: (plan: ApiPaydayPlan) => void;
}

export function RecurringConfirmSheet({
  item,
  accounts,
  rates,
  homeCurrency,
  todayIso,
  onClose,
  onCompleted,
  onPaydayPlan,
}: RecurringConfirmSheetProps) {
  const t = useTranslations("plan");
  const isIncome = item?.kind === "income";

  return (
    <ModalDialog
      open={item !== null}
      onClose={onClose}
      title={isIncome ? t("confirmReceivedTitle") : t("confirmPaidTitle")}
      variant="sheet"
    >
      {item ? (
        <ConfirmSheetForm
          key={item.id}
          item={item}
          accounts={accounts}
          rates={rates}
          homeCurrency={homeCurrency}
          todayIso={todayIso}
          onClose={onClose}
          onCompleted={onCompleted}
          onPaydayPlan={onPaydayPlan}
        />
      ) : null}
    </ModalDialog>
  );
}

function ConfirmSheetForm({
  item,
  accounts,
  rates,
  homeCurrency,
  todayIso,
  onClose,
  onCompleted,
  onPaydayPlan,
}: {
  item: ApiUpcomingItem;
  accounts: ApiAccountOption[];
  rates: ApiRate[];
  homeCurrency: string;
  todayIso: string;
  onClose: () => void;
  onCompleted?: () => void;
  onPaydayPlan?: (plan: ApiPaydayPlan) => void;
}) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const itemCurrency = item.currency ?? homeCurrency;
  const initialBaseMinor = item.amountMinor ?? 0;

  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.archived),
    [accounts],
  );
  const initialAccountId =
    activeAccounts.find((a) => a.id === item.defaultAccountId)?.id ??
    activeAccounts[0]?.id ??
    "";

  const [accountId, setAccountId] = useState(initialAccountId);
  const [occurredOn, setOccurredOn] = useState(todayIso);
  const [note, setNote] = useState(item.title);
  const [updateFuture, setUpdateFuture] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAccount = useMemo(
    () => activeAccounts.find((a) => a.id === accountId) ?? null,
    [activeAccounts, accountId],
  );

  // F10: Shared paired-amounts hook using the single rational rate resolver.
  const paired = usePairedAmounts({
    baseCurrency: itemCurrency,
    counterCurrency: selectedAccount?.currency ?? itemCurrency,
    homeCurrency,
    counterAccount: selectedAccount,
    initialRates: rates,
    initialBaseMinor,
  });

  const baseAmountChanged =
    paired.parsedBaseMinor !== null &&
    paired.parsedBaseMinor !== initialBaseMinor;

  const handleAccountChange = (nextAccId: string) => {
    setAccountId(nextAccId);
    const nextAcc = activeAccounts.find((a) => a.id === nextAccId) ?? null;
    // F10: Always reset account-currency amount when account changes; preserve base amount.
    paired.resetForCounterAccount(nextAcc);
  };

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item.recurringItemId) return;
    setError(null);

    if (!selectedAccount) {
      setError(t("validationAccount"));
      return;
    }

    const finalAccountMinor = paired.isCrossCurrency
      ? paired.parsedCounterMinor
      : paired.parsedBaseMinor;

    if (!finalAccountMinor || finalAccountMinor <= 0) {
      setError(t("validationAmount"));
      return;
    }

    let originalAmountMinor: number | null = null;
    if (paired.isCrossCurrency) {
      if (!paired.parsedBaseMinor || paired.parsedBaseMinor <= 0) {
        setError(t("validationAmount"));
        return;
      }
      originalAmountMinor = paired.parsedBaseMinor;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/recurring/${item.recurringItemId}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            occurrenceDate: item.date,
            accountId: selectedAccount.id,
            amountMinor: finalAccountMinor,
            originalAmountMinor,
            occurredOn,
            note: note.trim() || null,
            updateFutureAmount: baseAmountChanged ? updateFuture : false,
          }),
        },
      );

      if (res.status === 409) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "ITEM_INACTIVE") {
          setError(t("itemInactiveError"));
        } else if (data?.code === "SALARY_CANNOT_BE_SKIPPED") {
          setError(t("salaryCannotBeSkippedError"));
        } else if (data?.code === "PERIOD_START_BEFORE_CURRENT") {
          setError(t("periodStartBeforeCurrentError"));
        } else {
          setError(t("staleOccurrenceError"));
        }
        notifyDataChanged();
        onCompleted?.();
        router.refresh();
        return;
      }

      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }

      const data = (await res.json()) as {
        paydayPlan?: ApiPaydayPlan | null;
      };

      notifyDataChanged();
      onCompleted?.();
      router.refresh();
      onClose();
      if (data.paydayPlan && onPaydayPlan) {
        onPaydayPlan(data.paydayPlan);
      }
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSkip() {
    if (!item.recurringItemId) return;
    setError(null);
    setSkipping(true);
    try {
      const res = await fetch(
        `/api/v1/recurring/${item.recurringItemId}/skip`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ occurrenceDate: item.date }),
        },
      );
      if (res.status === 409) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "ITEM_INACTIVE") {
          setError(t("itemInactiveError"));
        } else if (data?.code === "SALARY_CANNOT_BE_SKIPPED") {
          setError(t("salaryCannotBeSkippedError"));
        } else if (data?.code === "PERIOD_START_BEFORE_CURRENT") {
          setError(t("periodStartBeforeCurrentError"));
        } else {
          setError(t("staleOccurrenceError"));
        }
        notifyDataChanged();
        onCompleted?.();
        router.refresh();
        return;
      }
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      notifyDataChanged();
      onCompleted?.();
      router.refresh();
      onClose();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSkipping(false);
    }
  }

  return (
    <form onSubmit={handleConfirm} className="space-y-4">
      <div className="space-y-0.5">
        <p className="text-base font-medium text-foreground">{item.title}</p>
        <p className="text-xs text-muted-foreground">
          {t("nextDueLabel", { date: item.date })}
        </p>
      </div>

      {/* Account */}
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-account`}
          className="block text-sm font-medium"
        >
          {item.kind === "income"
            ? t("accountRequiredLabel")
            : t("accountLabel")}
        </label>
        <select
          id={`${idPrefix}-account`}
          value={accountId}
          required
          onChange={(e) => handleAccountChange(e.target.value)}
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {activeAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {acc.name} ({acc.currency})
            </option>
          ))}
        </select>
      </div>

      {/* Single amount field when currencies match; two fields when they differ */}
      {!paired.isCrossCurrency ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-amount`}
            className="block text-sm font-medium"
          >
            {t("confirmAccountAmountLabel", { currency: itemCurrency })}
          </label>
          <AmountInput
            id={`${idPrefix}-amount`}
            currency={itemCurrency}
            required
            value={paired.baseInput}
            onChange={(e) => paired.setBaseValue(e.target.value)}
            className="min-h-11 text-base"
          />
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-base-amt`}
                className="block text-sm font-medium"
              >
                {t("confirmBaseAmountLabel", { currency: itemCurrency })}
              </label>
              <AmountInput
                id={`${idPrefix}-base-amt`}
                currency={itemCurrency}
                required
                value={paired.baseInput}
                onChange={(e) => paired.setBaseValue(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-acc-amt`}
                className="block text-sm font-medium"
              >
                {t("confirmAccountAmountLabel", {
                  currency: selectedAccount?.currency ?? homeCurrency,
                })}
              </label>
              <AmountInput
                id={`${idPrefix}-acc-amt`}
                currency={selectedAccount?.currency ?? homeCurrency}
                required
                value={paired.counterInput}
                onChange={(e) => paired.setCounterValue(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>
          </div>

          {paired.impliedRate && selectedAccount ? (
            <p className="text-xs text-muted-foreground">
              {t("confirmImpliedRate", {
                from: itemCurrency,
                rate: paired.impliedRate,
                to: selectedAccount.currency,
              })}
            </p>
          ) : null}
        </div>
      )}

      {baseAmountChanged ? (
        <div className="flex items-center gap-2.5">
          <input
            id={`${idPrefix}-update-future`}
            type="checkbox"
            checked={updateFuture}
            onChange={(e) => setUpdateFuture(e.target.checked)}
            className="size-4 rounded border-input accent-primary"
          />
          <label
            htmlFor={`${idPrefix}-update-future`}
            className="text-sm text-foreground"
          >
            {t("confirmUpdateFuture")}
          </label>
        </div>
      ) : null}

      {/* Date */}
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-date`}
          className="block text-sm font-medium"
        >
          {t("confirmDateLabel")}
        </label>
        <Input
          id={`${idPrefix}-date`}
          type="date"
          required
          max={todayIso}
          value={occurredOn}
          onChange={(e) => setOccurredOn(e.target.value)}
          className="min-h-11 text-base"
        />
      </div>

      {/* Note */}
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-note`}
          className="block text-sm font-medium"
        >
          {t("confirmNoteLabel")}
        </label>
        <Input
          id={`${idPrefix}-note`}
          type="text"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="min-h-11 text-base"
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-2">
        {!item.startsPeriod ? (
          <Button
            type="button"
            variant="ghost"
            disabled={submitting || skipping}
            aria-label={t("skipActionFor", {
              title: item.title,
              date: item.date,
            })}
            onClick={() => void handleSkip()}
          >
            {skipping ? t("skipping") : t("skipButton")}
          </Button>
        ) : (
          <span />
        )}

        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={submitting || skipping}>
            {submitting
              ? tCommon("saving")
              : item.kind === "income"
                ? t("confirmSaveReceived")
                : t("confirmSavePaid")}
          </Button>
        </div>
      </div>
    </form>
  );
}

interface RecurringSkipDialogProps {
  item: ApiUpcomingItem | null;
  onClose: () => void;
  onCompleted?: () => void;
}

export function RecurringSkipDialog({
  item,
  onClose,
  onCompleted,
}: RecurringSkipDialogProps) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tCommon = useTranslations("common");
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirmSkip() {
    if (!item?.recurringItemId) return;
    setError(null);
    setSkipping(true);
    try {
      const res = await fetch(
        `/api/v1/recurring/${item.recurringItemId}/skip`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ occurrenceDate: item.date }),
        },
      );
      if (res.status === 409) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "ITEM_INACTIVE") {
          setError(t("itemInactiveError"));
        } else if (data?.code === "SALARY_CANNOT_BE_SKIPPED") {
          setError(t("salaryCannotBeSkippedError"));
        } else if (data?.code === "PERIOD_START_BEFORE_CURRENT") {
          setError(t("periodStartBeforeCurrentError"));
        } else {
          setError(t("staleOccurrenceError"));
        }
        notifyDataChanged();
        onCompleted?.();
        router.refresh();
        return;
      }
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      notifyDataChanged();
      onCompleted?.();
      router.refresh();
      onClose();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSkipping(false);
    }
  }

  return (
    <ModalDialog
      open={item !== null}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={t("skipDialogTitle")}
    >
      {item ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("skipDialogBody", { title: item.title, date: item.date })}
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={skipping}
              onClick={() => {
                setError(null);
                onClose();
              }}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              disabled={skipping}
              onClick={() => void handleConfirmSkip()}
            >
              {skipping ? t("skipping") : t("skipThisTimeButton")}
            </Button>
          </div>
        </div>
      ) : null}
    </ModalDialog>
  );
}
