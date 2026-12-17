import { redirect } from "next/navigation";
import { HomeDashboard } from "@/components/home-dashboard";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountOptions,
} from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { getPlanSummary } from "@/server/plan";
import { getRatesToHome } from "@/server/rates";
import { listUpcoming } from "@/server/recurring";
import { getCachedUserSettings } from "@/server/users";

export default async function HomePage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const accounts = await listAccountOptions(user.id, { includeArchived: false });
  if (accounts.length === 0) {
    redirect("/onboarding");
  }

  const settings = await getCachedUserSettings(user.id);
  const currenciesNeedingDaily = await getUserCurrenciesNeedingDailyRates(
    user.id,
    settings.homeCurrency,
    settings.activeCurrencies,
  );

  const [plan, upcomingRes, ratesMap] = await Promise.all([
    getPlanSummary(user.id),
    listUpcoming(user.id, settings.homeCurrency, {
      days: 30,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    }),
    getRatesToHome(settings.homeCurrency, currenciesNeedingDaily),
  ]);

  return (
    <HomeDashboard
      initialPlan={plan}
      initialUpcoming={upcomingRes.items}
      accounts={accounts}
      rates={Array.from(ratesMap.values())}
    />
  );
}
