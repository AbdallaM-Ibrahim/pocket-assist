import { diffCalendarDays } from "./dates";

export type CategoryKind = "expense" | "income";

export interface DefaultCategorySeed {
  name: string;
  kind: CategoryKind;
  icon: string;
  isSystem: boolean;
}

export const DEFAULT_CATEGORIES: readonly DefaultCategorySeed[] = [
  { name: "Food & Dining", kind: "expense", icon: "utensils", isSystem: false },
  {
    name: "Groceries",
    kind: "expense",
    icon: "shopping-basket",
    isSystem: false,
  },
  { name: "Transport", kind: "expense", icon: "car", isSystem: false },
  { name: "Coffee & Snacks", kind: "expense", icon: "coffee", isSystem: false },
  {
    name: "Bills & Utilities",
    kind: "expense",
    icon: "receipt",
    isSystem: false,
  },
  { name: "Shopping", kind: "expense", icon: "shopping-bag", isSystem: false },
  { name: "Health", kind: "expense", icon: "heart-pulse", isSystem: false },
  { name: "Entertainment", kind: "expense", icon: "film", isSystem: false },
  { name: "Untracked", kind: "expense", icon: "help-circle", isSystem: true },
  { name: "Salary", kind: "income", icon: "briefcase", isSystem: false },
  { name: "Freelance", kind: "income", icon: "laptop", isSystem: false },
  { name: "Passive", kind: "income", icon: "trending-up", isSystem: false },
  { name: "Gift", kind: "income", icon: "gift", isSystem: false },
] as const;

export interface RankableCategory {
  id: string;
  name: string;
  kind: CategoryKind;
  isSystem: boolean;
}

export interface CategoryUsageTransaction {
  type: "expense" | "income" | "transfer" | "adjustment";
  categoryId: string | null;
  occurredOn: string;
}

const RECENCY_HALF_LIFE_DAYS = 14;

/**
 * Ranks expense categories for Quick Entry by frequency weighted by recency
 * (14-day half-life exponential decay) using the transaction's local calendar
 * date and the user's local today. Excludes system categories (e.g. Untracked)
 * and falls back to the input category order for a new user with no transactions.
 */
export function rankQuickEntryCategories<T extends RankableCategory>(
  categories: readonly T[],
  transactions: readonly CategoryUsageTransaction[],
  todayIso: string,
  limit = 6,
): T[] {
  const expenseCategories = categories.filter(
    (c) => c.kind === "expense" && !c.isSystem,
  );

  const scores = new Map<string, number>();

  for (const tx of transactions) {
    if (tx.type !== "expense" || !tx.categoryId) {
      continue;
    }
    const ageDays = Math.max(0, diffCalendarDays(tx.occurredOn, todayIso));
    const weight = Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
    scores.set(tx.categoryId, (scores.get(tx.categoryId) ?? 0) + weight);
  }

  return expenseCategories
    .map((category, index) => ({
      category,
      index,
      score: scores.get(category.id) ?? 0,
    }))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.index - b.index;
    })
    .slice(0, limit)
    .map((entry) => entry.category);
}
