import { NextResponse } from "next/server";
import { z } from "zod";
import { isoDateSchema } from "@/domain/dates";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { recordDailyCheckIn } from "@/server/notifications";

const createCheckInSchema = z
  .object({
    occurredOn: isoDateSchema.optional(),
  })
  .strict();

export async function POST(request: Request) {
  const authResult = await requireApiMutation(request, {
    expectJsonBody: true,
  });
  if (!authResult.ok) {
    return authResult.response;
  }

  const parsed = await parseJsonBody(request, createCheckInSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await recordDailyCheckIn(
    authResult.user.id,
    parsed.data.occurredOn,
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    { occurredOn: result.occurredOn, created: result.created },
    { status: result.created ? 201 : 200 },
  );
}
