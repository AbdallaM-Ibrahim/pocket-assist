"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { notifyDataChanged } from "@/lib/events";

export function CheckInHandler({ dateIso }: { dateIso?: string }) {
  const t = useTranslations("checkInPage");
  const [status, setStatus] = useState<"loading" | "success" | "invalid" | "error">("loading");
  const [recordedDate, setRecordedDate] = useState<string | null>(dateIso ?? null);

  const runCheckIn = useCallback(async (): Promise<{
    status: "success" | "invalid" | "error";
    occurredOn?: string;
  }> => {
    try {
      const res = await fetch("/api/v1/check-ins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dateIso ? { occurredOn: dateIso } : {}),
      });
      if (res.ok) {
        const data = (await res.json()) as { occurredOn: string };
        notifyDataChanged();
        return { status: "success", occurredOn: data.occurredOn };
      }
      if (res.status === 400) {
        return { status: "invalid" };
      }
      return { status: "error" };
    } catch {
      return { status: "error" };
    }
  }, [dateIso]);

  const handleRetry = useCallback(async () => {
    setStatus("loading");
    const result = await runCheckIn();
    if (result.occurredOn) setRecordedDate(result.occurredOn);
    setStatus(result.status);
  }, [runCheckIn]);

  useEffect(() => {
    let cancelled = false;
    void runCheckIn().then((result) => {
      if (cancelled) return;
      if (result.occurredOn) setRecordedDate(result.occurredOn);
      setStatus(result.status);
    });
    return () => {
      cancelled = true;
    };
  }, [runCheckIn]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {status === "success" ? t("successTitle") : t("title")}
        </CardTitle>
        <CardDescription>
          {status === "loading"
            ? t("recording")
            : status === "success" && recordedDate
              ? t("successBody", { date: recordedDate })
              : status === "invalid"
                ? t("invalidDate")
                : t("error")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        {status === "error" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleRetry()}
          >
            {t("retry")}
          </Button>
        ) : null}
        <Button asChild>
          <Link href="/">{t("goHome")}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
