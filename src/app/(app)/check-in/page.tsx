import { redirect } from "next/navigation";
import { CheckInHandler } from "@/components/check-in-handler";
import { getTodayInTimeZone } from "@/domain/dates";
import { isValidCheckInDate, sanitizeReturnPath } from "@/domain/notifications";
import { getSessionUser } from "@/server/api-auth";
import { getCachedUserSettings } from "@/server/users";

export default async function CheckInPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const params = await searchParams;
  const rawDate = typeof params.date === "string" ? params.date.trim() : "";

  const user = await getSessionUser();
  if (!user) {
    const returnPath = sanitizeReturnPath(
      rawDate ? `/check-in?date=${rawDate}` : "",
    );
    redirect(
      returnPath ? `/sign-in?next=${encodeURIComponent(returnPath)}` : "/sign-in",
    );
  }

  const settings = await getCachedUserSettings(user.id);
  const todayIso = getTodayInTimeZone(settings.timezone);
  const validDateIso =
    rawDate !== "" && isValidCheckInDate(rawDate, todayIso) ? rawDate : null;

  return <CheckInHandler dateIso={validDateIso} />;
}
