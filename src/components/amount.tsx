"use client";

import { useLocale, useTranslations } from "next-intl";
import { formatMoney } from "@/domain/money";
import { cn } from "@/lib/utils";
import { useHideAmounts } from "./hide-amounts-provider";

interface AmountProps {
  /** Integer minor units (e.g., piasters for EGP, cents for USD). */
  minorUnits: number;
  /** ISO 4217 3-letter currency code (e.g., "EGP", "USD"). */
  currency: string;
  className?: string;
}

export function Amount({ minorUnits, currency, className }: AmountProps) {
  const locale = useLocale();
  const t = useTranslations("amount");
  const { hideAmounts } = useHideAmounts();

  const formatted = formatMoney(minorUnits, currency, locale);

  return (
    <span
      className={cn(
        "inline-block tabular-nums transition-[filter] duration-150",
        hideAmounts && "select-none blur-md",
        className,
      )}
      aria-label={hideAmounts ? t("hiddenLabel") : formatted}
    >
      {formatted}
    </span>
  );
}
