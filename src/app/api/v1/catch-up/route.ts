import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  positiveAmountMinorSchema,
  safeTextSchema,
  signedAmountMinorSchema,
} from "@/domain/money";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { executeCatchUp } from "@/server/plan";

const uuidSchema = z.string().uuid();

const catchUpSchema = z
  .object({
    id: uuidSchema,
    occurredOn: boundedIsoDateSchema.optional(),
    accounts: z
      .array(
        z
          .object({
            accountId: uuidSchema,
            enteredBalanceMinor: signedAmountMinorSchema,
            expectedCalculatedBalanceMinor: signedAmountMinorSchema,
          })
          .strict(),
      )
      .min(1)
      .max(100),
    namedSpends: z
      .array(
        z
          .object({
            accountId: uuidSchema,
            amountMinor: positiveAmountMinorSchema,
            categoryId: uuidSchema.nullable().optional(),
            note: safeTextSchema(300).nullable().optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, catchUpSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await executeCatchUp(auth.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    {
      transactions: result.transactions,
      lastCatchUpAt: result.lastCatchUpAt,
      idempotentReplay: result.idempotentReplay,
    },
    { status: result.idempotentReplay ? 200 : 201 },
  );
}
