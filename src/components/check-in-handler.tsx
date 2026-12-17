"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { notifyDataChanged } from "@/lib/events";

function formatDateInWords(dateIso: string, locale: string): string {
  const [year, month, day] = dateIso.split("-").map(Number);
  const utcMidday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "full",
    timeZone: "UTC",
  }).format(utcMidday);
}

export function CheckInHandler({ dateIso }: { dateIso: string | null }) {
  const t = useTranslations("checkInPage");
  const locale = useLocale();
  const [status, setStatus] = useState<
    "idle" | "submitting" | "success" | "invalid" | "error"
  >(dateIso ? "idle" : "invalid");

  const formattedDate = dateIso ? formatDateInWords(dateIso, locale) : null;

  async function handleConfirmNoSpend() {
    if (!dateIso) return;
    setStatus("submitting");
    try {
      const res = await fetch("/api/v1/check-ins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ occurredOn: dateIso }),
      });
      if (res.ok) {
        notifyDataChanged();
        setStatus("success");
        return;
      }
      if (res.status === 400) {
        setStatus("invalid");
        return;
      }
      setStatus("error");
    } catch {
      setStatus("error");
    }
  }

  // S3: Invalid, missing, future or too-old date shows a plain message and no button.
  if (!dateIso || status === "invalid") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("invalidDate")}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (status === "success") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("successTitle")}</CardTitle>
          <CardDescription>
            {t("successBody", { date: formattedDate ?? dateIso })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/">{t("goHome")}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>
          {t("confirmBody", { date: formattedDate ?? dateIso })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            {t("error")}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            disabled={status === "submitting"}
            onClick={() => void handleConfirmNoSpend()}
          >
            {status === "submitting"
              ? t("submitting")
              : t("nothingSpentButton")}
          </Button>
          <Button asChild variant="outline">
            <Link href="/?quickEntry=1">{t("addSpendingButton")}</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/">{t("cancelButton")}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
