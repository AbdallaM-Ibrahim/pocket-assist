import { NextResponse } from "next/server";
import { updateNotificationSettingsSchema } from "@/domain/notifications";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  getNotificationState,
  updateNotificationSettings,
} from "@/server/notifications";

export async function GET() {
  const authResult = await requireApiUser();
  if (!authResult.ok) {
    return authResult.response;
  }

  const state = await getNotificationState(authResult.user.id);
  return NextResponse.json(state);
}

export async function PATCH(request: Request) {
  const authResult = await requireApiMutation(request, {
    expectJsonBody: true,
  });
  if (!authResult.ok) {
    return authResult.response;
  }

  const parsed = await parseJsonBody(
    request,
    updateNotificationSettingsSchema,
    { rejectEmptyObject: true },
  );
  if (!parsed.ok) {
    return parsed.response;
  }

  const settings = await updateNotificationSettings(
    authResult.user.id,
    parsed.data,
  );
  return NextResponse.json({ settings });
}
