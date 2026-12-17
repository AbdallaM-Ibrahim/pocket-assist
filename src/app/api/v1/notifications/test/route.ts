import { NextResponse } from "next/server";
import { requireApiMutation } from "@/server/api-auth";
import { sendTestNotification } from "@/server/notifications";

export async function POST(request: Request) {
  const authResult = await requireApiMutation(request);
  if (!authResult.ok) {
    return authResult.response;
  }

  const result = await sendTestNotification(authResult.user.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status },
    );
  }

  return NextResponse.json({
    sent: result.sent,
    failed: result.failed,
    removed: result.removed,
  });
}
