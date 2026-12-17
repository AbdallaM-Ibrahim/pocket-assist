import { NextResponse } from "next/server";
import { z } from "zod";
import { nonNegativeAmountMinorSchema } from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import { getPeriodById, updatePeriodSaving } from "@/server/plan";

const uuidSchema = z.string().uuid();

const updatePeriodSchema = z
  .object({
    savingMinor: nonNegativeAmountMinorSchema,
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
    return NextResponse.json({ error: "Period not found" }, { status: 404 });
  }

  const p = await getPeriodById(auth.user.id, id);
  if (!p) {
    return NextResponse.json({ error: "Period not found" }, { status: 404 });
  }

  return NextResponse.json({ period: p });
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
    return NextResponse.json({ error: "Period not found" }, { status: 404 });
  }

  const parsed = await parseJsonBody(request, updatePeriodSchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await updatePeriodSaving(
    auth.user.id,
    id,
    parsed.data.savingMinor,
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({
    period: result.period,
    paydayPlan: result.paydayPlan,
  });
}
