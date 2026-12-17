import { redirect } from "next/navigation";
import { CheckInHandler } from "@/components/check-in-handler";
import { isValidIsoDate } from "@/domain/dates";
import { getSessionUser } from "@/server/api-auth";

export default async function CheckInPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const params = await searchParams;
  const rawDate = typeof params.date === "string" ? params.date.trim() : "";
  const dateIso = isValidIsoDate(rawDate) ? rawDate : undefined;

  return <CheckInHandler dateIso={dateIso} />;
}
