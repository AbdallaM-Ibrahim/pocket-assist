import { redirect } from "next/navigation";
import { CatchUpFlow } from "@/components/catch-up-flow";
import { getTodayInTimeZone } from "@/domain/dates";
import { listAccountsWithBalances } from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { listCategories } from "@/server/categories";
import { getCachedUserSettings } from "@/server/users";

export default async function CatchUpPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const settings = await getCachedUserSettings(user.id);
  const [{ accounts }, categories] = await Promise.all([
    listAccountsWithBalances(user.id, settings.homeCurrency, {
      includeArchived: false,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    }),
    listCategories(user.id),
  ]);

  return (
    <CatchUpFlow
      accounts={accounts}
      categories={categories}
      todayIso={getTodayInTimeZone(settings.timezone)}
    />
  );
}
