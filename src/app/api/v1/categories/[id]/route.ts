import { NextResponse } from "next/server";
import { z } from "zod";
import { safeTextSchema } from "@/domain/money";
import { parseJsonBody, requireApiMutation } from "@/server/api-auth";
import { deleteCategory, updateCategory } from "@/server/categories";
import { getPgErrorCode } from "@/server/db/errors";

const uuidSchema = z.string().uuid();

const updateCategorySchema = z
  .object({
    name: safeTextSchema(60, 1).optional(),
    icon: safeTextSchema(40, 1).optional(),
  })
  .strict();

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
    return NextResponse.json({ error: "Category not found" }, { status: 404 });
  }

  const parsed = await parseJsonBody(request, updateCategorySchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const result = await updateCategory(auth.user.id, id, parsed.data);
    if (result.status === "not_found") {
      return NextResponse.json(
        { error: "Category not found" },
        { status: 404 },
      );
    }
    if (result.status === "system_category") {
      return NextResponse.json(
        { error: "System categories cannot be modified" },
        { status: 400 },
      );
    }
    return NextResponse.json({ category: result.category });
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
    return NextResponse.json({ error: "Category not found" }, { status: 404 });
  }

  const result = await deleteCategory(auth.user.id, id);
  if (result.status === "not_found") {
    return NextResponse.json({ error: "Category not found" }, { status: 404 });
  }
  if (result.status === "system_category") {
    return NextResponse.json(
      { error: "System categories cannot be deleted" },
      { status: 400 },
    );
  }
  if (result.status === "in_use") {
    return NextResponse.json(
      { error: "Category is in use by existing transactions or recurring items" },
      { status: 409 },
    );
  }

  return NextResponse.json({ deleted: true });
}
