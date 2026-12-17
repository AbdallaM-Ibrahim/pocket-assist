"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { notifyDataChanged } from "@/lib/events";

/**
 * Sends the browser's IANA timezone once after sign-in if the user's timezone
 * setting has not been persisted yet (C1, U1), then refreshes date-dependent data.
 */
export function TimezoneSync({
  initialTimezone,
}: {
  initialTimezone: string | null;
}) {
  const router = useRouter();
  const sentRef = useRef(false);

  useEffect(() => {
    if (initialTimezone !== null || sentRef.current) {
      return;
    }
    sentRef.current = true;
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!browserTz) return;

    void fetch("/api/v1/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: browserTz }),
    })
      .then((res) => {
        if (!res.ok) {
          sentRef.current = false;
          return;
        }
        notifyDataChanged();
        router.refresh();
      })
      .catch(() => {
        sentRef.current = false;
      });
  }, [initialTimezone, router]);

  return null;
}
