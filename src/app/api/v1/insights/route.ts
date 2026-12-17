import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/api-auth";
import { getInsightsData } from "@/server/insights";

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const insights = await getInsightsData(auth.user.id);
  return NextResponse.json(insights);
}
