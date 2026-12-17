import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/api-auth";
import { listUpcoming } from "@/server/recurring";
import { getOrCreateUserSettings } from "@/server/users";

export async function GET(request: Request) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const daysParam = url.searchParams.get("days");
  let days = 30;
  if (daysParam !== null) {
    const parsed = Number(daysParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      return NextResponse.json(
        { error: "days must be an integer between 1 and 365" },
        { status: 400 },
      );
    }
    days = parsed;
  }

  const settings = await getOrCreateUserSettings(auth.user.id);
  const result = await listUpcoming(auth.user.id, settings.homeCurrency, {
    days,
    timeZone: settings.timezone,
    activeCurrencies: settings.activeCurrencies,
  });

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    today: result.todayIso,
    days,
    items: result.items,
  });
}
