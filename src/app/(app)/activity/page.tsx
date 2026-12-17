import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ActivityList } from "@/components/activity-list";
import { getTodayInTimeZone } from "@/domain/dates";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountOptions,
} from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { listCategories } from "@/server/categories";
import { getRatesToHome } from "@/server/rates";
import { listTransactions } from "@/server/transactions";
import { getCachedUserSettings } from "@/server/users";

export default async function ActivityPage() {
  const t = await getTranslations("activity");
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

  const [txResult, accounts, categories, ratesMap] = await Promise.all([
    listTransactions(user.id, { limit: 30 }),
    listAccountOptions(user.id, { includeArchived: true }),
    listCategories(user.id),
    getRatesToHome(settings.homeCurrency, currenciesNeedingDaily),
  ]);

  const transactions = txResult.ok ? txResult.transactions : [];
  const nextCursor = txResult.ok ? txResult.nextCursor : null;

  const serializedTransactions = transactions.map((tx) => ({
    ...tx,
    occurredAt: tx.occurredAt.toISOString(),
  }));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <ActivityList
        initialTransactions={serializedTransactions}
        initialNextCursor={nextCursor}
        accounts={accounts}
        categories={categories}
        rates={Array.from(ratesMap.values())}
        homeCurrency={settings.homeCurrency}
        todayIso={getTodayInTimeZone(settings.timezone)}
      />
    </div>
  );
}
