import { redirect } from "next/navigation";
import { HomeDashboard } from "@/components/home-dashboard";
import { getSessionUser } from "@/server/api-auth";
import { getInsightsData } from "@/server/insights";
import { getPlanPageData } from "@/server/plan";

export default async function HomePage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  // N8: Load settings, accounts, recurring, upcoming, rates, and plan once in a
  // single REPEATABLE READ read-only transaction.
  const [data, insights] = await Promise.all([
    getPlanPageData(user.id),
    getInsightsData(user.id),
  ]);

  // I3: Redirect to onboarding only if onboarding is not completed and user has no accounts.
  if (data.settings.onboardingCompletedAt === null && data.accounts.length === 0) {
    redirect("/onboarding");
  }

  return (
    <HomeDashboard
      initialPlan={data.plan}
      initialUpcoming={data.upcomingItems}
      accounts={data.activeAccountOptions}
      rates={data.rates}
      initialWeeklyRecap={insights.weeklyRecap}
      initialStreak={insights.streak}
      initialCelebrations={insights.celebrations}
    />
  );
}
