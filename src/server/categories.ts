import { and, asc, count, desc, eq, gte, isNotNull, isNull } from "drizzle-orm";
import {
  DEFAULT_CATEGORIES,
  rankQuickEntryCategories,
  type CategoryKind,
} from "@/domain/categories";
import { addCalendarDays, getTodayInTimeZone } from "@/domain/dates";
import { db } from "./db";
import { getPgErrorCode } from "./db/errors";
import {
  category,
  recurringItem,
  transaction,
  type CategoryRow,
} from "./db/schema";

async function ensureDefaultCategories(userId: string): Promise<void> {
  const [existing] = await db
    .select({ total: count() })
    .from(category)
    .where(eq(category.userId, userId));

  if ((existing?.total ?? 0) > 0) {
    return;
  }

  await db
    .insert(category)
    .values(
      DEFAULT_CATEGORIES.map((item) => ({
        userId,
        name: item.name,
        kind: item.kind,
        icon: item.icon,
        isSystem: item.isSystem,
      })),
    )
    .onConflictDoNothing({
      target: [category.userId, category.kind, category.name],
    });
}

export async function listCategories(userId: string): Promise<CategoryRow[]> {
  await ensureDefaultCategories(userId);
  return db
    .select()
    .from(category)
    .where(eq(category.userId, userId))
    .orderBy(asc(category.kind), asc(category.isSystem), asc(category.createdAt));
}

export async function getQuickEntryCategoryIds(
  userId: string,
  timeZone?: string | null,
  categories?: readonly CategoryRow[],
): Promise<string[]> {
  const allCategories = categories ?? (await listCategories(userId));
  const todayIso = getTodayInTimeZone(timeZone);
  const ninetyDaysAgoIso = addCalendarDays(todayIso, -90);

  // Filter to non-deleted, categorised expense rows by local date BEFORE applying the row limit.
  const recentExpenses = await db
    .select({
      type: transaction.type,
      categoryId: transaction.categoryId,
      occurredOn: transaction.occurredOn,
    })
    .from(transaction)
    .where(
      and(
        eq(transaction.userId, userId),
        isNull(transaction.deletedAt),
        eq(transaction.type, "expense"),
        isNotNull(transaction.categoryId),
        gte(transaction.occurredOn, ninetyDaysAgoIso),
      ),
    )
    .orderBy(desc(transaction.occurredOn), desc(transaction.createdAt))
    .limit(500);

  return rankQuickEntryCategories(
    allCategories,
    recentExpenses,
    todayIso,
    6,
  ).map((c) => c.id);
}

export async function createCategory(
  userId: string,
  input: { name: string; kind: CategoryKind; icon?: string },
): Promise<CategoryRow> {
  await ensureDefaultCategories(userId);
  const [created] = await db
    .insert(category)
    .values({
      userId,
      name: input.name.trim(),
      kind: input.kind,
      icon: input.icon?.trim() || "tag",
      isSystem: false,
    })
    .returning();
  return created;
}

export async function updateCategory(
  userId: string,
  id: string,
  input: { name?: string; icon?: string },
): Promise<
  | { status: "ok"; category: CategoryRow }
  | { status: "not_found" }
  | { status: "system_category" }
> {
  const [existing] = await db
    .select()
    .from(category)
    .where(and(eq(category.userId, userId), eq(category.id, id)))
    .limit(1);

  if (!existing) {
    return { status: "not_found" };
  }
  if (existing.isSystem) {
    return { status: "system_category" };
  }

  const updates: Partial<typeof category.$inferInsert> = {};
  if (input.name !== undefined) {
    updates.name = input.name.trim();
  }
  if (input.icon !== undefined) {
    updates.icon = input.icon.trim() || "tag";
  }

  if (Object.keys(updates).length === 0) {
    return { status: "ok", category: existing };
  }

  const [updated] = await db
    .update(category)
    .set(updates)
    .where(and(eq(category.userId, userId), eq(category.id, id)))
    .returning();

  return { status: "ok", category: updated };
}

export async function deleteCategory(
  userId: string,
  id: string,
): Promise<
  | { status: "deleted" }
  | { status: "not_found" }
  | { status: "system_category" }
  | { status: "in_use" }
> {
  const [existing] = await db
    .select()
    .from(category)
    .where(and(eq(category.userId, userId), eq(category.id, id)))
    .limit(1);

  if (!existing) {
    return { status: "not_found" };
  }
  if (existing.isSystem) {
    return { status: "system_category" };
  }

  const [[txUsage], [recUsage]] = await Promise.all([
    db
      .select({ total: count() })
      .from(transaction)
      .where(
        and(
          eq(transaction.userId, userId),
          isNull(transaction.deletedAt),
          eq(transaction.categoryId, id),
        ),
      ),
    db
      .select({ total: count() })
      .from(recurringItem)
      .where(
        and(eq(recurringItem.userId, userId), eq(recurringItem.categoryId, id)),
      ),
  ]);

  if ((txUsage?.total ?? 0) > 0 || (recUsage?.total ?? 0) > 0) {
    return { status: "in_use" };
  }

  try {
    await db
      .delete(category)
      .where(and(eq(category.userId, userId), eq(category.id, id)));
  } catch (err) {
    if (getPgErrorCode(err) === "23503") {
      return { status: "in_use" };
    }
    throw err;
  }

  return { status: "deleted" };
}
