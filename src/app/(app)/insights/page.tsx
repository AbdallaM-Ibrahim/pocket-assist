import { redirect } from "next/navigation";
import { InsightsDashboard } from "@/components/insights-dashboard";
import { getSessionUser } from "@/server/api-auth";
import { getInsightsData } from "@/server/insights";

export default async function InsightsPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const data = await getInsightsData(user.id);
  return <InsightsDashboard initialData={data} />;
}
