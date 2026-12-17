import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import { positiveAmountMinorSchema, safeTextSchema } from "@/domain/money";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import {
  executeSalaryPaydayTx,
  loadExistingPaydayPlanTx,
} from "@/server/plan";
import { confirmRecurringOccurrence } from "@/server/recurring";

const uuidSchema = z.string().uuid();

const confirmSchema = z
  .object({
    occurrenceDate: boundedIsoDateSchema,
    accountId: uuidSchema,
    amountMinor: positiveAmountMinorSchema,
    originalAmountMinor: positiveAmountMinorSchema.nullable().optional(),
    occurredOn: boundedIsoDateSchema.optional(),
    note: safeTextSchema(500).nullable().optional(),
    updateFutureAmount: z.boolean().optional(),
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

  const parsed = await parseJsonBody(request, confirmSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await confirmRecurringOccurrence(
    auth.user.id,
    id,
    parsed.data,
    {
      onSalaryPayday: executeSalaryPaydayTx,
      loadExistingPaydayPlan: loadExistingPaydayPlanTx,
    },
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    {
      item: result.item,
      transaction: result.transaction,
      paydayPlan: result.paydayPlan,
      idempotentReplay: result.idempotentReplay,
    },
    { status: result.idempotentReplay ? 200 : 201 },
  );
}
