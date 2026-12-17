"use client";

import { useEffect, useRef } from "react";

/**
 * Sends the browser's IANA timezone once after sign-in if the user's timezone
 * setting has not been persisted yet (C1).
 */
export function TimezoneSync({
  initialTimezone,
}: {
  initialTimezone: string | null;
}) {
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
        }
      })
      .catch(() => {
        sentRef.current = false;
      });
  }, [initialTimezone]);

  return null;
}
