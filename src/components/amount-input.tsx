"use client";

import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useHideAmounts } from "./hide-amounts-provider";

type AmountInputProps = ComponentProps<typeof Input>;

/**
 * Amount text input that conceals its value when the user's Hide Amounts
 * privacy toggle is enabled, revealing it while focused (C11).
 */
export function AmountInput({ className, ...props }: AmountInputProps) {
  const { hideAmounts } = useHideAmounts();

  return (
    <Input
      type="text"
      inputMode="decimal"
      className={cn(
        "tabular-nums transition-[filter] duration-150",
        hideAmounts && "blur-sm focus:blur-none",
        className,
      )}
      {...props}
    />
  );
}
