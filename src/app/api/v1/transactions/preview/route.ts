import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import { positiveAmountMinorSchema } from "@/domain/money";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { previewTransactionImpact } from "@/server/plan";

const uuidSchema = z.string().uuid();

const previewTransactionSchema = z
  .object({
    accountId: uuidSchema,
    type: z.enum(["expense", "income", "transfer"]),
    amountMinor: positiveAmountMinorSchema,
    occurredOn: boundedIsoDateSchema.optional(),
    destinationAccountId: uuidSchema.nullable().optional(),
    destinationAmountMinor: positiveAmountMinorSchema.nullable().optional(),
  })
  .strict();

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, previewTransactionSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await previewTransactionImpact(auth.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(result.preview);
}
