"use client";

import { useTranslations } from "next-intl";

interface NameLengthCounterProps {
  value: string;
  max: number;
  errorId?: string;
}

/**
 * E13: Shows a live character counter when within 10 characters of `max`,
 * and an inline validation message if the limit is exceeded (never cuts silently).
 */
export function NameLengthCounter({
  value,
  max,
  errorId,
}: NameLengthCounterProps) {
  const tCommon = useTranslations("common");
  const length = value.length;
  const trimmedLength = value.trim().length;
  const isOver = trimmedLength > max;
  const showCounter = length >= max - 10;

  if (!showCounter && !isOver) {
    return null;
  }

  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      {isOver ? (
        <p id={errorId} role="alert" className="text-destructive">
          {tCommon("nameTooLong", { max })}
        </p>
      ) : (
        <span />
      )}
      <span
        aria-live="polite"
        className={
          isOver
            ? "shrink-0 font-medium tabular-nums text-destructive"
            : "shrink-0 tabular-nums text-muted-foreground"
        }
      >
        {length} / {max}
      </span>
    </div>
  );
}
