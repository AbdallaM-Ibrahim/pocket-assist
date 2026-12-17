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
import {
  createAccount,
  getAccountWithBalance,
  listAccountOptions,
  listAccountsWithBalances,
} from "@/server/accounts";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import { getOrCreateUserSettings } from "@/server/users";

const createAccountSchema = z
  .object({
    name: safeTextSchema(100, 1),
    type: z.enum(["cash", "debit", "credit", "wallet"]),
    currency: currencyCodeSchema,
    openingBalanceMinor: signedAmountMinorSchema.optional(),
    includeInSpendable: z.boolean().optional(),
    customRateToHome: customRateDecimalStringSchema.nullable().optional(),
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

export async function GET(request: Request) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const includeArchived = url.searchParams.get("includeArchived") === "true";
  const view = url.searchParams.get("view");

  const settings = await getOrCreateUserSettings(auth.user.id);

  if (view === "options") {
    const accounts = await listAccountOptions(auth.user.id, {
      includeArchived,
    });
    return NextResponse.json({
      homeCurrency: settings.homeCurrency,
      activeCurrencies: settings.activeCurrencies,
      accounts,
    });
  }

  const result = await listAccountsWithBalances(
    auth.user.id,
    settings.homeCurrency,
    {
      includeArchived,
      timeZone: settings.timezone,
      activeCurrencies: settings.activeCurrencies,
    },
  );

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    activeCurrencies: settings.activeCurrencies,
    accounts: result.accounts,
    totalNetHomeMinor: result.totalNetHomeMinor,
    missingRateCurrencies: result.missingRateCurrencies,
  });
}

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, createAccountSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const createdResult = await createAccount(auth.user.id, parsed.data);
  if (!createdResult.ok) {
    return NextResponse.json(
      { error: createdResult.error, code: createdResult.code },
      { status: createdResult.status },
    );
  }

  const computed = await getAccountWithBalance(
    auth.user.id,
    createdResult.account.id,
    createdResult.homeCurrency,
    {
      timeZone: createdResult.timezone,
      activeCurrencies: createdResult.activeCurrencies,
    },
  );

  return NextResponse.json(
    { account: computed ?? createdResult.account },
    { status: 201 },
  );
}
