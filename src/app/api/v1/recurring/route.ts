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
import { createRecurringItem, listRecurringItems } from "@/server/recurring";
import { getOrCreateUserSettings } from "@/server/users";

const uuidSchema = z.string().uuid();

const createRecurringSchema = z
  .object({
    kind: z.enum(["bill", "subscription", "income"]),
    name: safeTextSchema(100, 1),
    amountMinor: positiveAmountMinorSchema,
    currency: currencyCodeSchema,
    isVariable: z.boolean().optional(),
    startsPeriod: z.boolean().optional(),
    intervalUnit: z.enum(["month", "year"]).optional(),
    intervalCount: z.number().int().min(1).max(60).optional(),
    anchorDay: z.number().int().min(1).max(31).optional(),
    nextDueDate: boundedIsoDateSchema,
    defaultAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const settings = await getOrCreateUserSettings(auth.user.id);
  const result = await listRecurringItems(auth.user.id, settings.homeCurrency, {
    timeZone: settings.timezone,
    activeCurrencies: settings.activeCurrencies,
  });

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    items: result.items,
    subscriptionBurn: result.subscriptionBurn,
  });
}

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, createRecurringSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await createRecurringItem(auth.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({ item: result.item }, { status: 201 });
}
