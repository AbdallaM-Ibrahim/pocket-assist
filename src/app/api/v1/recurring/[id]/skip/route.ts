import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { skipRecurringOccurrence } from "@/server/recurring";

const uuidSchema = z.string().uuid();

const skipSchema = z
  .object({
    occurrenceDate: boundedIsoDateSchema,
  })
  .strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  const parsed = await parseJsonBody(request, skipSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await skipRecurringOccurrence(
    auth.user.id,
    id,
    parsed.data.occurrenceDate,
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({
    item: result.item,
    skipped: result.skipped,
  });
}
