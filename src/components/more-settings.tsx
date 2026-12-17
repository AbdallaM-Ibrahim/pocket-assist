"use client";

import { LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useOfflineQueue } from "@/components/offline-provider";
import { authClient } from "@/lib/auth-client";
import { broadcastSessionEvent } from "@/lib/offline-store";
import { unsubscribeCurrentDeviceBestEffort } from "@/lib/push-client";

const emptySubscribe = () => () => {};

export function MoreSettings({
  email,
  homeCurrency,
}: {
  email: string;
  homeCurrency: string;
}) {
  const router = useRouter();
  const t = useTranslations("more");
  const tOffline = useTranslations("offline");
  const tCommon = useTranslations("common");
  const { entries: offlineEntries, clearUserOfflineData } = useOfflineQueue();
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const [signingOut, setSigningOut] = useState(false);
  const [confirmClearPending, setConfirmClearPending] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const activeTheme = mounted ? theme : undefined;

  async function handleSignOut(confirmedClear = false) {
    setSignOutError(null);
    if (offlineEntries.length > 0 && !confirmedClear) {
      setConfirmClearPending(true);
      return;
    }
    setSigningOut(true);
    try {
      // Best-effort push unsubscribe for this device (bounded timeout, never blocks sign-out).
      await unsubscribeCurrentDeviceBestEffort();
      // O4: Sign out first; if sign-out fails nothing is deleted.
      const result = await authClient.signOut();
      if (result?.error) {
        setSignOutError(t("signOutError"));
        return;
      }
      broadcastSessionEvent({ type: "sign_out", userId: null });
      // O4: Clear local cache and queue only after sign-out succeeds; surface cleanup failures.
      try {
        await clearUserOfflineData();
      } catch {
        setSignOutError(tOffline("signOutCleanupError"));
        return;
      }
      router.replace("/sign-in");
      router.refresh();
    } catch {
      setSignOutError(t("signOutError"));
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("appearanceTitle")}</CardTitle>
          <CardDescription>{t("appearanceDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={activeTheme === "dark" ? "default" : "outline"}
              size="sm"
              onClick={() => setTheme("dark")}
              aria-pressed={activeTheme === "dark"}
            >
              <Moon className="size-4" aria-hidden="true" />
              <span>{t("themeDark")}</span>
            </Button>
            <Button
              type="button"
              variant={activeTheme === "light" ? "default" : "outline"}
              size="sm"
              onClick={() => setTheme("light")}
              aria-pressed={activeTheme === "light"}
            >
              <Sun className="size-4" aria-hidden="true" />
              <span>{t("themeLight")}</span>
            </Button>
            <Button
              type="button"
              variant={activeTheme === "system" ? "default" : "outline"}
              size="sm"
              onClick={() => setTheme("system")}
              aria-pressed={activeTheme === "system"}
            >
              <Monitor className="size-4" aria-hidden="true" />
              <span>{t("themeSystem")}</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("accountTitle")}</CardTitle>
          <CardDescription>{t("signedInAs", { email })}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("homeCurrency", { currency: homeCurrency })}
          </p>
          {signOutError ? (
            <p role="alert" className="text-sm text-destructive">
              {signOutError}
            </p>
          ) : null}
          {confirmClearPending && offlineEntries.length > 0 ? (
            <div
              role="alert"
              className="space-y-3 rounded-xl border border-destructive/40 bg-destructive/10 p-3.5 text-sm"
            >
              <p className="text-destructive">
                {tOffline("signOutPendingWarning", {
                  count: offlineEntries.length,
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleSignOut(true)}
                  disabled={signingOut}
                >
                  {tOffline("signOutConfirmClear")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmClearPending(false)}
                  disabled={signingOut}
                >
                  {tCommon("cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleSignOut(false)}
              disabled={signingOut}
            >
              <LogOut className="size-4" aria-hidden="true" />
              <span>{signingOut ? t("signingOut") : t("signOut")}</span>
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
