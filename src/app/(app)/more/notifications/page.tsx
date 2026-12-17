import { redirect } from "next/navigation";
import { NotificationsSettings } from "@/components/notifications-settings";
import { getSessionUser } from "@/server/api-auth";
import { getNotificationState } from "@/server/notifications";

export default async function NotificationsPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const initialState = await getNotificationState(user.id);
  return <NotificationsSettings initialState={initialState} />;
}
