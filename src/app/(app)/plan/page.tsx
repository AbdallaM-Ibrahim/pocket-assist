import { redirect } from "next/navigation";
import { PlanManager } from "@/components/plan-manager";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountOptions,
} from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { listCategories } from "@/server/categories";
import { getPlanSummary } from "@/server/plan";
import { getRatesToHome } from "@/server/rates";
import { listRecurringItems, listUpcoming } from "@/server/recurring";
import { getCachedUserSettings } from "@/server/users";

export default async function PlanPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const settings = await getCachedUserSettings(user.id);
  const currenciesNeedingDaily = await getUserCurrenciesNeedingDailyRates(
    user.id,
    settings.homeCurrency,
    settings.activeCurrencies,
  );

  const [plan, upcomingRes, recurringRes, accounts, categories, ratesMap] =
    await Promise.all([
      getPlanSummary(user.id),
      listUpcoming(user.id, settings.homeCurrency, {
        days: 30,
        timeZone: settings.timezone,
        activeCurrencies: settings.activeCurrencies,
      }),
      listRecurringItems(user.id, settings.homeCurrency, {
        timeZone: settings.timezone,
        activeCurrencies: settings.activeCurrencies,
      }),
      listAccountOptions(user.id, { includeArchived: false }),
      listCategories(user.id),
      getRatesToHome(settings.homeCurrency, currenciesNeedingDaily),
    ]);

  return (
    <PlanManager
      initialPlan={plan}
      initialUpcoming={upcomingRes.items}
      initialItems={recurringRes.items}
      initialBurn={recurringRes.subscriptionBurn}
      accounts={accounts}
      categories={categories}
      rates={Array.from(ratesMap.values())}
      homeCurrency={settings.homeCurrency}
      activeCurrencies={settings.activeCurrencies}
      todayIso={plan.todayIso}
    />
  );
}
