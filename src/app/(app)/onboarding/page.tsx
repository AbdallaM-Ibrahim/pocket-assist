import { redirect } from "next/navigation";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { getTodayInTimeZone } from "@/domain/dates";
import { listAccountOptions } from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { getCachedUserSettings } from "@/server/users";

export default async function OnboardingPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const accounts = await listAccountOptions(user.id, { includeArchived: false });
  if (accounts.length > 0) {
    redirect("/");
  }

  const settings = await getCachedUserSettings(user.id);

  return (
    <OnboardingWizard
      homeCurrency={settings.homeCurrency}
      activeCurrencies={settings.activeCurrencies}
      todayIso={getTodayInTimeZone(settings.timezone)}
    />
  );
}
