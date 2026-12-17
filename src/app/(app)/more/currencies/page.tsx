import { redirect } from "next/navigation";
import { CurrenciesManager } from "@/components/currencies-manager";
import { getSessionUser } from "@/server/api-auth";
import { listAvailableCurrencies } from "@/server/rates";
import {
  getCachedUserSettings,
  getLockedCurrenciesForUser,
  isHomeCurrencyLocked,
} from "@/server/users";

export default async function CurrenciesPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const [settings, lockedSet, homeCurrencyLocked] = await Promise.all([
    getCachedUserSettings(user.id),
    getLockedCurrenciesForUser(user.id),
    isHomeCurrencyLocked(user.id),
  ]);

  const { currencies, fromFallback } = await listAvailableCurrencies(
    settings.activeCurrencies,
  );

  const catalogCodes = new Set(currencies.map((c) => c.code));
  const merged = [...currencies];
  for (const code of settings.activeCurrencies) {
    if (!catalogCodes.has(code)) {
      merged.push({ code, name: code, symbol: null });
    }
  }
  merged.sort((a, b) => a.code.localeCompare(b.code));

  return (
    <CurrenciesManager
      initialHomeCurrency={settings.homeCurrency}
      initialActiveCurrencies={settings.activeCurrencies}
      lockedCurrencies={Array.from(lockedSet)}
      homeCurrencyLocked={homeCurrencyLocked}
      catalog={merged}
      fromFallback={fromFallback}
    />
  );
}
