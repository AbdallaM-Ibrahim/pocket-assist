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
    const headers: Record<string, string> = {};
    if (result.retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(result.retryAfterSeconds);
    }
    return NextResponse.json(
      {
        error: result.error,
        ...(result.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: result.retryAfterSeconds }
          : {}),
      },
      { status: result.status, headers },
    );
  }

  return NextResponse.json({
    sent: result.sent,
    failed: result.failed,
    removed: result.removed,
    removedDeviceIds: result.removedDeviceIds,
  });
}
