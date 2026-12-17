import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import { positiveAmountMinorSchema, safeTextSchema } from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import { createManualPotEntry, listPotEntries } from "@/server/plan";
import { getOrCreateUserSettings } from "@/server/users";

const createPotEntrySchema = z
  .object({
    kind: z.enum(["manual", "withdraw", "invest"]),
    amountMinor: positiveAmountMinorSchema,
    occurredOn: boundedIsoDateSchema.optional(),
    note: safeTextSchema(300).nullable().optional(),
  })
  .strict();

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const [settings, pot] = await Promise.all([
    getOrCreateUserSettings(auth.user.id),
    listPotEntries(auth.user.id),
  ]);

  return NextResponse.json({
    homeCurrency: settings.homeCurrency,
    balanceMinor: pot.balanceMinor,
    investedTotalMinor: pot.investedTotalMinor,
    entries: pot.entries,
  });
}

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, createPotEntrySchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await createManualPotEntry(auth.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    {
      entry: result.entry,
      balanceMinor: result.balanceMinor,
      investedTotalMinor: result.investedTotalMinor,
    },
    { status: 201 },
  );
}
