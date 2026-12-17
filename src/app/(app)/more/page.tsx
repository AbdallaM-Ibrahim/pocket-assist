import { Bell, ChevronRight, Coins, RefreshCw, Tag, Wallet } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MoreSettings } from "@/components/more-settings";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getSessionUser } from "@/server/api-auth";
import { getCachedUserSettings } from "@/server/users";

export default async function MorePage() {
  const t = await getTranslations("more");
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const settings = await getCachedUserSettings(user.id);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>

      <Card>
        <CardHeader>
          <CardTitle>{t("manageTitle")}</CardTitle>
          <CardDescription>{t("manageDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border p-0">
          <Link
            href="/more/accounts"
            className="flex items-center justify-between gap-4 px-6 py-4 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-3">
              <Wallet
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("accountsLink")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("accountsLinkDescription")}
                </p>
              </div>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden="true"
            />
          </Link>

          <Link
            href="/more/categories"
            className="flex items-center justify-between gap-4 px-6 py-4 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-3">
              <Tag
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("categoriesLink")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("categoriesLinkDescription")}
                </p>
              </div>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden="true"
            />
          </Link>

          <Link
            href="/more/currencies"
            className="flex items-center justify-between gap-4 px-6 py-4 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-3">
              <Coins
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("currenciesLink")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("currenciesLinkDescription")}
                </p>
              </div>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden="true"
            />
          </Link>

          <Link
            href="/catch-up"
            className="flex items-center justify-between gap-4 px-6 py-4 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-3">
              <RefreshCw
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("catchUpLink")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("catchUpLinkDescription")}
                </p>
              </div>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden="true"
            />
          </Link>

          <Link
            href="/more/notifications"
            className="flex items-center justify-between gap-4 px-6 py-4 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-3">
              <Bell
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("notificationsLink")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("notificationsLinkDescription")}
                </p>
              </div>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden="true"
            />
          </Link>
        </CardContent>
      </Card>

      <MoreSettings
        email={user.email}
        homeCurrency={settings.homeCurrency}
      />
    </div>
  );
}
