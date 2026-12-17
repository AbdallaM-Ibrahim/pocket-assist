"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import { buildPaydayReceipt } from "@/domain/plan";
import type { ApiPaydayPlan } from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface PaydayPlanSheetProps {
  plan: ApiPaydayPlan | null;
  homeCurrency: string;
  onClose: () => void;
}

export function PaydayPlanSheet({
  plan,
  homeCurrency,
  onClose,
}: PaydayPlanSheetProps) {
  const t = useTranslations("plan");

  return (
    <ModalDialog
      open={plan !== null}
      onClose={onClose}
      title={t("paydayTitle")}
      variant="sheet"
    >
      {plan ? (
        <PaydayPlanForm
          key={plan.period.id}
          initialPlan={plan}
          homeCurrency={homeCurrency}
          onClose={onClose}
        />
      ) : null}
    </ModalDialog>
  );
}

function PaydayPlanForm({
  initialPlan,
  homeCurrency,
  onClose,
}: {
  initialPlan: ApiPaydayPlan;
  homeCurrency: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tCelebrations = useTranslations("celebrations");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const digits = getCurrencyFractionDigits(homeCurrency);
  const [snapshot, setSnapshot] = useState<ApiPaydayPlan>(initialPlan);
  const receipt = buildPaydayReceipt(snapshot);
  const [savingInput, setSavingInput] = useState(() =>
    minorUnitsToDecimalString(initialPlan.savingMinor, digits),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedInput = savingInput.trim();
  const parsedSavingMinor =
    trimmedInput.length > 0
      ? parseDecimalToMinorUnits(trimmedInput, homeCurrency)
      : null;
  const isInvalidSaving =
    trimmedInput.length === 0 ||
    parsedSavingMinor === null ||
    parsedSavingMinor < 0;
  const savingChanged =
    !isInvalidSaving && parsedSavingMinor !== snapshot.savingMinor;

  async function handleUpdateSaving(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    // N2: Clearing the saving field must show a validation error, not close the sheet.
    if (isInvalidSaving || parsedSavingMinor === null) {
      setError(t("validationSavingRequired"));
      return;
    }

    if (!savingChanged) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/v1/periods/${snapshot.period.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ savingMinor: parsedSavingMinor }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "INSUFFICIENT_POT_BALANCE") {
          setError(t("paydaySavingInsufficientError"));
          return;
        }
        setError(tCommon("errorGeneric"));
        return;
      }

      const data = (await res.json()) as { paydayPlan?: ApiPaydayPlan };
      if (data.paydayPlan) {
        setSnapshot(data.paydayPlan);
        setSavingInput(
          minorUnitsToDecimalString(data.paydayPlan.savingMinor, digits),
        );
      }
      notifyDataChanged();
      router.refresh();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSaving(false);
    }
  }

  const savingInputId = `${idPrefix}-saving`;
  const savingErrorId = `${idPrefix}-saving-err`;

  return (
    <form onSubmit={handleUpdateSaving} noValidate className="space-y-5">
      <div className="celebration-card rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-emerald-950 dark:text-emerald-100">
        <span
          aria-hidden="true"
          className="celebration-spark absolute end-8 inset-block-start-2 size-1.5 rounded-full bg-emerald-500"
        />
        <span
          aria-hidden="true"
          className="celebration-spark absolute end-16 inset-block-end-2 size-1 rounded-full bg-teal-400 [animation-delay:160ms]"
        />
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
          >
            <Sparkles className="size-4" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide opacity-80">
              {tCelebrations("paydayBadge")}
            </p>
            <p className="text-sm font-medium">
              {tCelebrations("paydayHeadline")}
            </p>
          </div>
        </div>
      </div>

      <p className="text-sm text-muted-foreground">{t("paydaySubtitle")}</p>

      {snapshot.sweepSkippedIncomplete ? (
        <div
          role="status"
          className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-xs text-muted-foreground"
        >
          {t("paydaySweepSkippedIncomplete", {
            pairs: snapshot.missingRatePairs.join(", "),
          })}
        </div>
      ) : null}

      {snapshot.safeToSpendAfterIncomplete ? (
        <div
          role="status"
          className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-xs text-muted-foreground"
        >
          {t("paydayRemainderIncompleteNotice", {
            pairs: snapshot.missingRatePairs.join(", "),
          })}
        </div>
      ) : null}

      {/* Renders the exact stored snapshot through buildPaydayReceipt */}
      <dl className="divide-y divide-border rounded-xl border border-border bg-muted/20 px-4">
        {receipt.spendableBeforeMinor !== null ? (
          <div className="flex items-center justify-between gap-4 py-3 text-sm">
            <dt className="text-muted-foreground">
              {t("paydaySpendableBefore")}
            </dt>
            <dd className="shrink-0 whitespace-nowrap font-medium">
              <Amount
                minorUnits={receipt.spendableBeforeMinor}
                currency={homeCurrency}
              />
            </dd>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySalary")}</dt>
          <dd className="shrink-0 whitespace-nowrap text-end font-semibold">
            <div>
              +{" "}
              <Amount
                minorUnits={receipt.salaryAmountHomeMinor}
                currency={homeCurrency}
              />
            </div>
            {receipt.salaryOriginalAmountMinor !== null &&
            receipt.salaryOriginalCurrency &&
            receipt.salaryOriginalCurrency !== homeCurrency ? (
              <div className="text-xs font-normal text-muted-foreground">
                <Amount
                  minorUnits={receipt.salaryOriginalAmountMinor}
                  currency={receipt.salaryOriginalCurrency}
                />
              </div>
            ) : null}
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydayBills")}</dt>
          <dd className="shrink-0 whitespace-nowrap font-medium">
            −{" "}
            <Amount
              minorUnits={receipt.billsReservedMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydayCard")}</dt>
          <dd className="shrink-0 whitespace-nowrap font-medium">
            −{" "}
            <Amount
              minorUnits={receipt.creditOwedMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySetAsides")}</dt>
          <dd className="shrink-0 whitespace-nowrap font-medium">
            −{" "}
            <Amount
              minorUnits={receipt.setAsidesMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySaving")}</dt>
          <dd className="shrink-0 whitespace-nowrap font-medium">
            −{" "}
            <Amount
              minorUnits={receipt.savingMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3.5 text-base font-semibold">
          <dt>{t("paydaySafeToSpend")}</dt>
          <dd className="shrink-0 whitespace-nowrap">
            {receipt.safeToSpendAfterIncomplete ? (
              <span className="text-muted-foreground">
                {t("paydayIncompleteRemainder")}
              </span>
            ) : (
              <Amount
                minorUnits={receipt.safeToSpendAfterMinor}
                currency={homeCurrency}
              />
            )}
          </dd>
        </div>
      </dl>

      {receipt.sweptMinor !== 0 ? (
        <p className="text-xs text-muted-foreground">
          {t.rich("paydaySweptNote", {
            amount: () => (
              <Amount minorUnits={receipt.sweptMinor} currency={homeCurrency} />
            ),
          })}
        </p>
      ) : null}

      <div className="space-y-1.5">
        <label htmlFor={savingInputId} className="block text-sm font-medium">
          {t("paydayAdjustSaving", { currency: homeCurrency })}
        </label>
        <AmountInput
          id={savingInputId}
          currency={homeCurrency}
          value={savingInput}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={error ? savingErrorId : undefined}
          onChange={(e) => {
            setSavingInput(e.target.value);
            if (error) setError(null);
          }}
          className="min-h-11 text-base"
        />
        {error ? (
          <p id={savingErrorId} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <Button type="submit" disabled={saving}>
          {saving
            ? tCommon("saving")
            : savingChanged
              ? t("paydaySaveAdjustment")
              : t("paydayDone")}
        </Button>
      </div>
    </form>
  );
}
