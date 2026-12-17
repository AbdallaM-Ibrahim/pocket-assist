import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiMutation, requireApiUser } from "@/server/api-auth";
import { deletePotEntry, getPotEntryById } from "@/server/plan";

const uuidSchema = z.string().uuid();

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
    return NextResponse.json({ error: "Pot entry not found" }, { status: 404 });
  }

  const entry = await getPotEntryById(auth.user.id, id);
  if (!entry) {
    return NextResponse.json({ error: "Pot entry not found" }, { status: 404 });
  }

  return NextResponse.json({ entry });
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
    return NextResponse.json({ error: "Pot entry not found" }, { status: 404 });
  }

  const result = await deletePotEntry(auth.user.id, id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({ deleted: true, balanceMinor: result.balanceMinor });
}
