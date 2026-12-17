import { NextResponse } from "next/server";
import { z } from "zod";
import { safeTextSchema } from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  createCategory,
  getQuickEntryCategoryIds,
  listCategories,
} from "@/server/categories";
import { getPgErrorCode } from "@/server/db/errors";
import { getOrCreateUserSettings } from "@/server/users";

const createCategorySchema = z
  .object({
    name: safeTextSchema(60, 1),
    kind: z.enum(["expense", "income"]),
    icon: safeTextSchema(40, 1).optional(),
  })
  .strict();

export async function GET() {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const [categories, settings] = await Promise.all([
    listCategories(auth.user.id),
    getOrCreateUserSettings(auth.user.id),
  ]);
  const quickEntryIds = await getQuickEntryCategoryIds(
    auth.user.id,
    settings.timezone,
    categories,
  );

  return NextResponse.json({ categories, quickEntryIds });
}

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, createCategorySchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const created = await createCategory(auth.user.id, parsed.data);
    return NextResponse.json({ category: created }, { status: 201 });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      return NextResponse.json(
        { error: "Category with that name already exists" },
        { status: 409 },
      );
    }
    throw err;
  }
}
