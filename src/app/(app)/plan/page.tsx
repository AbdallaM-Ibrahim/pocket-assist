import { redirect } from "next/navigation";
import { PlanManager } from "@/components/plan-manager";
import { getSessionUser } from "@/server/api-auth";
import { getPlanPageData } from "@/server/plan";

export default async function PlanPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  // N8: Single consistent REPEATABLE READ snapshot shared across Plan sections.
  const data = await getPlanPageData(user.id);

  return (
    <PlanManager
      initialPlan={data.plan}
      initialUpcoming={data.upcomingItems}
      initialItems={data.recurringItems}
      initialBurn={data.subscriptionBurn}
      accounts={data.activeAccountOptions}
      categories={data.categories}
      rates={data.rates}
      homeCurrency={data.settings.homeCurrency}
      activeCurrencies={data.settings.activeCurrencies}
      todayIso={data.plan.todayIso}
    />
  );
}
