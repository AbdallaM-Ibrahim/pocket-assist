"use client";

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
          plan={plan}
          homeCurrency={homeCurrency}
          onClose={onClose}
        />
      ) : null}
    </ModalDialog>
  );
}

function PaydayPlanForm({
  plan,
  homeCurrency,
  onClose,
}: {
  plan: ApiPaydayPlan;
  homeCurrency: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useTranslations("plan");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const digits = getCurrencyFractionDigits(homeCurrency);
  const [savingInput, setSavingInput] = useState(() =>
    minorUnitsToDecimalString(plan.savingMinor, digits),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedSavingMinor = parseDecimalToMinorUnits(savingInput, homeCurrency);
  const deltaSaving =
    parsedSavingMinor !== null ? parsedSavingMinor - plan.savingMinor : 0;
  const adjustedSafeToSpendMinor = plan.safeToSpendAfterMinor - deltaSaving;
  const savingChanged =
    parsedSavingMinor !== null && parsedSavingMinor !== plan.savingMinor;

  async function handleUpdateSaving(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!savingChanged) {
      onClose();
      return;
    }
    if (parsedSavingMinor === null || parsedSavingMinor < 0) {
      setError(t("validationAmount"));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/periods/${plan.period.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ savingMinor: parsedSavingMinor }),
      });
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      notifyDataChanged();
      router.refresh();
      onClose();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleUpdateSaving} className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("paydaySubtitle")}</p>

      <dl className="divide-y divide-border rounded-xl border border-border bg-muted/20 px-4">
        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySalary")}</dt>
          <dd className="font-semibold">
            <Amount
              minorUnits={plan.salaryAmountHomeMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        {plan.sweptMinor !== 0 ? (
          <div className="flex items-center justify-between gap-4 py-3 text-sm">
            <dt className="text-muted-foreground">{t("paydaySwept")}</dt>
            <dd className="font-medium">
              <Amount minorUnits={plan.sweptMinor} currency={homeCurrency} />
            </dd>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydayBills")}</dt>
          <dd className="font-medium">
            <Amount
              minorUnits={plan.billsReservedMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydayCard")}</dt>
          <dd className="font-medium">
            <Amount minorUnits={plan.creditOwedMinor} currency={homeCurrency} />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySetAsides")}</dt>
          <dd className="font-medium">
            <Amount minorUnits={plan.setAsidesMinor} currency={homeCurrency} />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3 text-sm">
          <dt className="text-muted-foreground">{t("paydaySaving")}</dt>
          <dd className="font-medium">
            <Amount
              minorUnits={parsedSavingMinor ?? plan.savingMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>

        <div className="flex items-center justify-between gap-4 py-3.5 text-base font-semibold">
          <dt>{t("paydaySafeToSpend")}</dt>
          <dd>
            <Amount
              minorUnits={adjustedSafeToSpendMinor}
              currency={homeCurrency}
            />
          </dd>
        </div>
      </dl>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-saving`}
          className="block text-sm font-medium"
        >
          {t("paydayAdjustSaving", { currency: homeCurrency })}
        </label>
        <AmountInput
          id={`${idPrefix}-saving`}
          value={savingInput}
          onChange={(e) => setSavingInput(e.target.value)}
          className="min-h-11 text-base"
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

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
