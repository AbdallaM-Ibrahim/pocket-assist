import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { ActivityList } from "@/components/activity-list";
import { getTodayInTimeZone, isBoundedIsoDate } from "@/domain/dates";
import {
  getUserCurrenciesNeedingDailyRates,
  listAccountOptions,
} from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { listCategories } from "@/server/categories";
import { getRatesToHome } from "@/server/rates";
import { listTransactions } from "@/server/transactions";
import { getCachedUserSettings } from "@/server/users";

const uuidSchema = z.string().uuid();

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations("activity");
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const sp = await searchParams;
  const rawCategoryId =
    typeof sp.categoryId === "string" ? sp.categoryId : undefined;
  const rawUntracked =
    typeof sp.untracked === "string" ? sp.untracked : undefined;
  const rawFrom = typeof sp.from === "string" ? sp.from : undefined;
  const rawTo = typeof sp.to === "string" ? sp.to : undefined;

  const initialUntracked = rawUntracked === "1" || rawUntracked === "true";
  const initialCategoryId =
    !initialUntracked &&
    rawCategoryId &&
    uuidSchema.safeParse(rawCategoryId).success
      ? rawCategoryId
      : "";
  const initialFrom = rawFrom && isBoundedIsoDate(rawFrom) ? rawFrom : "";
  const initialTo = rawTo && isBoundedIsoDate(rawTo) ? rawTo : "";

  const settings = await getCachedUserSettings(user.id);
  const currenciesNeedingDaily = await getUserCurrenciesNeedingDailyRates(
    user.id,
    settings.homeCurrency,
    settings.activeCurrencies,
  );

  const [txResult, accounts, categories, ratesMap] = await Promise.all([
    listTransactions(user.id, {
      limit: 30,
      categoryId: initialCategoryId || undefined,
      untracked: initialUntracked,
      from: initialFrom || undefined,
      to: initialTo || undefined,
    }),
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
        initialCategoryId={initialCategoryId}
        initialUntracked={initialUntracked}
        initialFrom={initialFrom}
        initialTo={initialTo}
      />
    </div>
  );
}
