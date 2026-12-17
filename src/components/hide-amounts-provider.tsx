"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from "react";

interface HideAmountsContextValue {
  hideAmounts: boolean;
  isUpdating: boolean;
  toggleHideAmounts: () => Promise<void>;
}

const HideAmountsContext = createContext<HideAmountsContextValue | null>(null);

export function HideAmountsProvider({
  initialHideAmounts,
  children,
}: {
  initialHideAmounts: boolean;
  children: ReactNode;
}) {
  const [hideAmounts, setHideAmounts] = useState(initialHideAmounts);
  const [isUpdating, setIsUpdating] = useState(false);

  const toggleHideAmounts = useCallback(async () => {
    const nextValue = !hideAmounts;
    setHideAmounts(nextValue);
    setIsUpdating(true);

    try {
      const response = await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hideAmounts: nextValue }),
      });

      if (!response.ok) {
        setHideAmounts(!nextValue);
      }
    } catch {
      setHideAmounts(!nextValue);
    } finally {
      setIsUpdating(false);
    }
  }, [hideAmounts]);

  return (
    <HideAmountsContext.Provider
      value={{ hideAmounts, isUpdating, toggleHideAmounts }}
    >
      {children}
    </HideAmountsContext.Provider>
  );
}

export function useHideAmounts(): HideAmountsContextValue {
  const ctx = useContext(HideAmountsContext);
  if (!ctx) {
    throw new Error("useHideAmounts must be used within HideAmountsProvider");
  }
  return ctx;
}
