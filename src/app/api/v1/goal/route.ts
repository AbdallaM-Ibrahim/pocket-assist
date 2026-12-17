import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import { positiveAmountMinorSchema, safeTextSchema } from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import { deleteGoal, getGoal, upsertGoal } from "@/server/plan";

const upsertGoalSchema = z
  .object({
    name: safeTextSchema(100, 1),
    targetAmountMinor: positiveAmountMinorSchema,
    targetDate: boundedIsoDateSchema,
  })
  .strict();

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const g = await getGoal(auth.user.id);
  if (!g) {
    return NextResponse.json({ error: "Goal not found" }, { status: 404 });
  }

  return NextResponse.json({ goal: g });
}

export async function PUT(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, upsertGoalSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const saved = await upsertGoal(auth.user.id, parsed.data);
  return NextResponse.json({ goal: saved });
}

export async function DELETE(request: Request) {
  const auth = await requireApiMutation(request);
  if (!auth.ok) {
    return auth.response;
  }

  const deleted = await deleteGoal(auth.user.id);
  if (!deleted) {
    return NextResponse.json({ error: "Goal not found" }, { status: 404 });
  }

  return NextResponse.json({ deleted: true });
}
