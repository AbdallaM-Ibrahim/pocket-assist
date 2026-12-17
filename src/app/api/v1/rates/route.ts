import { NextResponse } from "next/server";
import { currencyCodeSchema } from "@/domain/money";
import { getUserCurrenciesNeedingDailyRates } from "@/server/accounts";
import { requireApiUser } from "@/server/api-auth";
import { getDailyRate, getRatesToHome } from "@/server/rates";
import { getOrCreateUserSettings } from "@/server/users";

export async function GET(request: Request) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const settings = await getOrCreateUserSettings(auth.user.id);
  const url = new URL(request.url);
  const baseParam = url.searchParams.get("base");
  const quoteParam = url.searchParams.get("quote");

  if (baseParam && quoteParam) {
    const parsedBase = currencyCodeSchema.safeParse(baseParam);
    const parsedQuote = currencyCodeSchema.safeParse(quoteParam);
    if (!parsedBase.success || !parsedQuote.success) {
      return NextResponse.json(
        { error: "Invalid base or quote currency" },
        { status: 400 },
      );
    }
    if (
      !settings.activeCurrencies.includes(parsedBase.data) ||
      !settings.activeCurrencies.includes(parsedQuote.data)
    ) {
      return NextResponse.json(
        { error: "Requested currency is not enabled" },
        { status: 400 },
      );
    }
    const rate = await getDailyRate(parsedBase.data, parsedQuote.data);
    return NextResponse.json({
      homeCurrency: settings.homeCurrency,
      rates: rate ? [rate] : [],
    });
  }

  const currenciesNeedingDaily = await getUserCurrenciesNeedingDailyRates(
    auth.user.id,
    settings.homeCurrency,
    settings.activeCurrencies,
  );
  const ratesMap = await getRatesToHome(
    settings.homeCurrency,
    currenciesNeedingDaily,
  );

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    rates: Array.from(ratesMap.values()),
  });
}
