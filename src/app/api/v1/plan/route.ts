import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/api-auth";
import { getPlanSummary } from "@/server/plan";

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const summary = await getPlanSummary(auth.user.id);
  return NextResponse.json(summary);
}
