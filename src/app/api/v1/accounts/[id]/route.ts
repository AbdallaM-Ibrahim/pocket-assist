import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  customRateDecimalStringSchema,
  percentageDecimalStringSchema,
} from "@/domain/exchange";
import {
  currencyCodeSchema,
  nonNegativeAmountMinorSchema,
  safeTextSchema,
  signedAmountMinorSchema,
} from "@/domain/money";
import { getAccountWithBalance, updateAccount } from "@/server/accounts";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import { getOrCreateUserSettings } from "@/server/users";

const uuidSchema = z.string().uuid();

const updateAccountSchema = z
  .object({
    name: safeTextSchema(100, 1).optional(),
    type: z.enum(["cash", "debit", "credit", "wallet"]).optional(),
    currency: currencyCodeSchema.optional(),
    openingBalanceMinor: signedAmountMinorSchema.optional(),
    includeInSpendable: z.boolean().optional(),
    customRateToHome: customRateDecimalStringSchema.nullable().optional(),
    archived: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    creditBillingMode: z
      .enum(["statement", "per_purchase"])
      .nullable()
      .optional(),
    creditLimitMinor: nonNegativeAmountMinorSchema.nullable().optional(),
    creditDueDay: z.number().int().min(1).max(31).nullable().optional(),
    creditDueAfterDays: z.number().int().min(1).max(365).nullable().optional(),
    certificateAmountMinor: nonNegativeAmountMinorSchema.nullable().optional(),
    certificatePercentage: percentageDecimalStringSchema.nullable().optional(),
    certificateEndDate: boundedIsoDateSchema.nullable().optional(),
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
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const settings = await getOrCreateUserSettings(auth.user.id);
  const account = await getAccountWithBalance(
    auth.user.id,
    id,
    settings.homeCurrency,
    {
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    },
  );
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  return NextResponse.json({ account });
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
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const parsed = await parseJsonBody(request, updateAccountSchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  const updatedResult = await updateAccount(auth.user.id, id, parsed.data);
  if (!updatedResult.ok) {
    return NextResponse.json(
      { error: updatedResult.error, code: updatedResult.code },
      { status: updatedResult.status },
    );
  }

  const computed = await getAccountWithBalance(
    auth.user.id,
    updatedResult.account.id,
    updatedResult.homeCurrency,
    {
      timeZone: updatedResult.timezone,
      activeCurrencies: updatedResult.activeCurrencies,
    },
  );

  return NextResponse.json({ account: computed ?? updatedResult.account });
}
