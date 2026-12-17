import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiMutation } from "@/server/api-auth";
import { deletePushSubscriptionById } from "@/server/notifications";

const idParamSchema = z.string().uuid();

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const authResult = await requireApiMutation(request);
  if (!authResult.ok) {
    return authResult.response;
  }

  const { id } = await context.params;
  const parsedId = idParamSchema.safeParse(id);
  if (!parsedId.success) {
    return NextResponse.json(
      { error: "Subscription not found" },
      { status: 404 },
    );
  }

  const result = await deletePushSubscriptionById(
    authResult.user.id,
    parsedId.data,
  );
  if (!result.deleted) {
    return NextResponse.json(
      { error: "Subscription not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({ deleted: true });
}
