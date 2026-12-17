import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/api-auth";
import { getHomeRetentionData, getInsightsData } from "@/server/insights";

export async function GET(request: Request) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  if (url.searchParams.get("scope") === "home") {
    const retention = await getHomeRetentionData(auth.user.id);
    return NextResponse.json(retention);
  }

  const insights = await getInsightsData(auth.user.id);
  return NextResponse.json(insights);
}
