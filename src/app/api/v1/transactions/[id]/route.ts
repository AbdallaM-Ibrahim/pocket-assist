import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  currencyCodeSchema,
  positiveAmountMinorSchema,
  safeTextSchema,
  signedAmountMinorSchema,
} from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  deleteTransaction,
  getTransactionById,
  updateTransaction,
} from "@/server/transactions";

const uuidSchema = z.string().uuid();

const updateTransactionSchema = z
  .object({
    accountId: uuidSchema.optional(),
    type: z.enum(["expense", "income", "transfer", "adjustment"]).optional(),
    amountMinor: signedAmountMinorSchema.optional(),
    categoryId: uuidSchema.nullable().optional(),
    occurredOn: boundedIsoDateSchema.optional(),
    note: safeTextSchema(500).nullable().optional(),
    destinationAccountId: uuidSchema.nullable().optional(),
    destinationAmountMinor: positiveAmountMinorSchema.nullable().optional(),
    originalAmountMinor: positiveAmountMinorSchema.nullable().optional(),
    originalCurrency: currencyCodeSchema.nullable().optional(),
  })
  .strict();

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Transaction not found" },
      { status: 404 },
    );
  }

  const tx = await getTransactionById(auth.user.id, id);
  if (!tx) {
    return NextResponse.json(
      { error: "Transaction not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({ transaction: tx });
}

export async function PATCH(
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
      { error: "Transaction not found" },
      { status: 404 },
    );
  }

  const parsed = await parseJsonBody(request, updateTransactionSchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await updateTransaction(auth.user.id, id, parsed.data);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({ transaction: result.transaction });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireApiMutation(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Transaction not found" },
      { status: 404 },
    );
  }

  const result = await deleteTransaction(auth.user.id, id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({ deleted: true });
}
