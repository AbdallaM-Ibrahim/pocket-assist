import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  currencyCodeSchema,
  positiveAmountMinorSchema,
  safeTextSchema,
} from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  deleteRecurringItem,
  getRecurringItemById,
  updateRecurringItem,
} from "@/server/recurring";

const uuidSchema = z.string().uuid();

const updateRecurringSchema = z
  .object({
    name: safeTextSchema(100, 1).optional(),
    amountMinor: positiveAmountMinorSchema.optional(),
    currency: currencyCodeSchema.optional(),
    isVariable: z.boolean().optional(),
    startsPeriod: z.boolean().optional(),
    intervalUnit: z.enum(["month", "year"]).optional(),
    intervalCount: z.number().int().min(1).max(60).optional(),
    anchorDay: z.number().int().min(1).max(31).optional(),
    nextDueDate: boundedIsoDateSchema.optional(),
    defaultAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    active: z.boolean().optional(),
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
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  const item = await getRecurringItemById(auth.user.id, id);
  if (!item) {
    return NextResponse.json(
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({ item });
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
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  const parsed = await parseJsonBody(request, updateRecurringSchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await updateRecurringItem(auth.user.id, id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({ item: result.item });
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
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  const deleted = await deleteRecurringItem(auth.user.id, id);
  if (!deleted) {
    return NextResponse.json(
      { error: "Recurring item not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({ deleted: true });
}
