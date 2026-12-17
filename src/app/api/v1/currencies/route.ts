import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/api-auth";
import { listAvailableCurrencies } from "@/server/rates";
import {
  getLockedCurrenciesForUser,
  getOrCreateUserSettings,
} from "@/server/users";

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const [settings, lockedSet] = await Promise.all([
    getOrCreateUserSettings(auth.user.id),
    getLockedCurrenciesForUser(auth.user.id),
  ]);

  const { currencies, fromFallback } = await listAvailableCurrencies(
    settings.activeCurrencies,
  );

  // Ensure all active currencies appear in the list even if the upstream catalog omits one.
  const catalogCodes = new Set(currencies.map((c) => c.code));
  const merged = [...currencies];
  for (const code of settings.activeCurrencies) {
    if (!catalogCodes.has(code)) {
      merged.push({ code, name: code, symbol: null });
    }
  }
  merged.sort((a, b) => a.code.localeCompare(b.code));

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    activeCurrencies: settings.activeCurrencies,
    lockedCurrencies: Array.from(lockedSet),
    currencies: merged,
    fromFallback,
  });
}
