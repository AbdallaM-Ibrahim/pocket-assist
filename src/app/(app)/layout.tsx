import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { HideAmountsProvider } from "@/components/hide-amounts-provider";
import { OfflineProvider } from "@/components/offline-provider";
import { TimezoneSync } from "@/components/timezone-sync";
import { getTodayInTimeZone } from "@/domain/dates";
import { sanitizeReturnPath } from "@/domain/notifications";
import { getSessionUser } from "@/server/api-auth";
import { getCachedUserSettings } from "@/server/users";

export default async function AuthenticatedAppLayout({
  children,
}: {
  children: ReactNode;
}) {
  const user = await getSessionUser();
  if (!user) {
    const reqHeaders = await headers();
    const returnPath = sanitizeReturnPath(reqHeaders.get("x-return-path"));
    redirect(
      returnPath ? `/sign-in?next=${encodeURIComponent(returnPath)}` : "/sign-in",
    );
  }

  const settings = await getCachedUserSettings(user.id);
  const todayIso = getTodayInTimeZone(settings.timezone);

  return (
    <HideAmountsProvider initialHideAmounts={settings.hideAmounts}>
      <TimezoneSync initialTimezone={settings.timezone} />
      <OfflineProvider userId={user.id}>
        <AppShell todayIso={todayIso}>{children}</AppShell>
      </OfflineProvider>
    </HideAmountsProvider>
  );
}
