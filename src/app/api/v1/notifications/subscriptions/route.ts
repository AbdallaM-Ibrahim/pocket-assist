import { NextResponse } from "next/server";
import {
  createPushSubscriptionSchema,
  MAX_PUSH_ENDPOINT_LENGTH,
} from "@/domain/notifications";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import {
  deletePushSubscriptionByEndpoint,
  upsertPushSubscription,
} from "@/server/notifications";

export async function POST(request: Request) {
  const authResult = await requireApiMutation(request, {
    expectJsonBody: true,
  });
  if (!authResult.ok) {
    return authResult.response;
  }

  const parsed = await parseJsonBody(request, createPushSubscriptionSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await upsertPushSubscription(authResult.user.id, {
    endpoint: parsed.data.endpoint,
    p256dh: parsed.data.keys.p256dh,
    auth: parsed.data.keys.auth,
    userAgentLabel: parsed.data.userAgentLabel,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    { device: result.device, created: result.created },
    { status: result.created ? 201 : 200 },
  );
}

export async function DELETE(request: Request) {
  const authResult = await requireApiMutation(request);
  if (!authResult.ok) {
    return authResult.response;
  }

  const url = new URL(request.url);
  const endpoint = url.searchParams.get("endpoint")?.trim() ?? "";
  if (endpoint.length === 0 || endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return NextResponse.json(
      { error: "Missing or invalid endpoint query parameter" },
      { status: 400 },
    );
  }

  const result = await deletePushSubscriptionByEndpoint(
    authResult.user.id,
    endpoint,
  );
  return NextResponse.json(result);
}
