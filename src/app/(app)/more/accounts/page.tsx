import { redirect } from "next/navigation";
import { AccountsManager } from "@/components/accounts-manager";
import { listAccountsWithBalances } from "@/server/accounts";
import { getSessionUser } from "@/server/api-auth";
import { getCachedUserSettings } from "@/server/users";

export default async function AccountsPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const settings = await getCachedUserSettings(user.id);
  const { accounts, totalNetHomeMinor } = await listAccountsWithBalances(
    user.id,
    settings.homeCurrency,
    {
      includeArchived: false,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    },
  );

  return (
    <AccountsManager
      initialAccounts={accounts}
      initialTotalNetHomeMinor={totalNetHomeMinor}
      homeCurrency={settings.homeCurrency}
      activeCurrencies={settings.activeCurrencies}
    />
  );
}
