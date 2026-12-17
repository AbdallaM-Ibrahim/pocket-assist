import { redirect } from "next/navigation";
import { HomeDashboard } from "@/components/home-dashboard";
import { getSessionUser } from "@/server/api-auth";
import { getHomeRetentionData } from "@/server/insights";
import { getPlanPageData } from "@/server/plan";

export default async function HomePage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  // N8 + N12: Load plan data and bounded home retention data only.
  const [data, retention] = await Promise.all([
    getPlanPageData(user.id),
    getHomeRetentionData(user.id),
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
      initialWeeklyRecap={retention.weeklyRecap}
      initialStreak={retention.streak}
      initialCelebrations={retention.celebrations}
      initialCheckIn={retention.checkIn}
    />
  );
}
