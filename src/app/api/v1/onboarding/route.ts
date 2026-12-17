import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  currencyCodeSchema,
  nonNegativeAmountMinorSchema,
  positiveAmountMinorSchema,
  safeTextSchema,
  signedAmountMinorSchema,
} from "@/domain/money";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { completeOnboarding } from "@/server/plan";

const onboardingSchema = z
  .object({
    accounts: z
      .array(
        z
          .object({
            name: safeTextSchema(100, 1),
            type: z.enum(["cash", "debit", "credit", "wallet"]),
            currency: currencyCodeSchema,
            openingBalanceMinor: signedAmountMinorSchema,
            includeInSpendable: z.boolean().optional(),
            creditBillingMode: z
              .enum(["statement", "per_purchase"])
              .nullable()
              .optional(),
            creditDueDay: z.number().int().min(1).max(31).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    salary: z
      .object({
        name: safeTextSchema(100, 1).optional(),
        amountMinor: positiveAmountMinorSchema,
        currency: currencyCodeSchema,
        usualDay: z.number().int().min(1).max(31),
        receivingAccountIndex: z.number().int().min(0).max(19),
      })
      .strict(),
    minimumMonthlySavingMinor: nonNegativeAmountMinorSchema,
    goal: z
      .object({
        name: safeTextSchema(100, 1),
        targetAmountMinor: positiveAmountMinorSchema,
        targetDate: boundedIsoDateSchema,
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, onboardingSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await completeOnboarding(auth.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    {
      accounts: result.accounts,
      salaryItem: result.salaryItem,
      settings: result.settings,
      goal: result.goal,
    },
    { status: 201 },
  );
}
