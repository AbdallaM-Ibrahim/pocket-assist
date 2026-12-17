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
import { authClient } from "@/lib/auth-client";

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
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const activeTheme = mounted ? theme : undefined;

  async function handleSignOut() {
    setSignOutError(null);
    setSigningOut(true);
    try {
      const result = await authClient.signOut();
      if (result?.error) {
        setSignOutError(t("signOutError"));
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
          <Button
            type="button"
            variant="outline"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            <LogOut className="size-4" aria-hidden="true" />
            <span>{signingOut ? t("signingOut") : t("signOut")}</span>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
