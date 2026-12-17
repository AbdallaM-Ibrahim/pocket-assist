"use client";

import { useTranslations } from "next-intl";
import { useId, useState, type ChangeEvent, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { exceedsMaxAmount } from "@/domain/money";
import { cn } from "@/lib/utils";
import { useHideAmounts } from "./hide-amounts-provider";

interface AmountInputProps extends ComponentProps<typeof Input> {
  currency?: string;
}

/**
 * Amount text input that:
 * - Conceals its value when the user's Hide Amounts privacy toggle is enabled,
 *   revealing it while focused (C11).
 * - Stops accepting input beyond MAX_AMOUNT_MINOR, keeps what was typed, and
 *   shows an inline limit message when hit (E11).
 */
export function AmountInput({
  className,
  currency = "EGP",
  onChange,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: AmountInputProps) {
  const { hideAmounts } = useHideAmounts();
  const tCommon = useTranslations("common");
  const [limitHit, setLimitHit] = useState(false);
  const limitErrorId = useId();

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const nextValue = event.target.value;
    if (exceedsMaxAmount(nextValue, currency)) {
      setLimitHit(true);
      return;
    }
    if (limitHit) {
      setLimitHit(false);
    }
    onChange?.(event);
  }

  const describedBy = [ariaDescribedBy, limitHit ? limitErrorId : undefined]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="space-y-1">
      <Input
        type="text"
        inputMode="decimal"
        aria-invalid={limitHit ? "true" : ariaInvalid}
        aria-describedby={describedBy || undefined}
        onChange={handleChange}
        className={cn(
          "tabular-nums transition-[filter] duration-150",
          hideAmounts && "blur-sm focus:blur-none",
          className,
        )}
        {...props}
      />
      {limitHit ? (
        <p id={limitErrorId} role="alert" className="text-xs text-destructive">
          {tCommon("amountExceedsLimit")}
        </p>
      ) : null}
    </div>
  );
}
