import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATEGORIES,
  rankQuickEntryCategories,
  type CategoryUsageTransaction,
} from "./categories";

describe("quick-entry category ranking", () => {
  const seeded = DEFAULT_CATEGORIES.map((c, idx) => ({
    id: `cat-${idx}`,
    ...c,
  }));

  it("falls back to first 6 non-system expense defaults for a new user", () => {
    const ranked = rankQuickEntryCategories(seeded, [], "2026-12-17");
    expect(ranked).toHaveLength(6);
    expect(ranked.map((c) => c.name)).toEqual([
      "Food & Dining",
      "Groceries",
      "Transport",
      "Coffee & Snacks",
      "Bills & Utilities",
      "Shopping",
    ]);
    expect(ranked.some((c) => c.isSystem)).toBe(false);
    expect(ranked.some((c) => c.kind === "income")).toBe(false);
  });

  it("ranks by frequency weighted by recency using local calendar dates", () => {
    const health = seeded.find((c) => c.name === "Health")!;
    const entertainment = seeded.find((c) => c.name === "Entertainment")!;
    const shopping = seeded.find((c) => c.name === "Shopping")!;

    const txs: CategoryUsageTransaction[] = [
      // Health used once today (weight ~1.0)
      {
        type: "expense",
        categoryId: health.id,
        occurredOn: "2026-12-17",
      },
      // Entertainment used 3 times 60 days ago (weight ~3 * 0.5^(60/14) ≈ 0.15)
      {
        type: "expense",
        categoryId: entertainment.id,
        occurredOn: "2026-10-18",
      },
      {
        type: "expense",
        categoryId: entertainment.id,
        occurredOn: "2026-10-18",
      },
      {
        type: "expense",
        categoryId: entertainment.id,
        occurredOn: "2026-10-18",
      },
      // Shopping used twice today (weight ~2.0)
      {
        type: "expense",
        categoryId: shopping.id,
        occurredOn: "2026-12-17",
      },
      {
        type: "expense",
        categoryId: shopping.id,
        occurredOn: "2026-12-17",
      },
    ];

    const ranked = rankQuickEntryCategories(seeded, txs, "2026-12-17");
    expect(ranked[0]?.name).toBe("Shopping");
    expect(ranked[1]?.name).toBe("Health");
    expect(ranked[2]?.name).toBe("Entertainment");
  });
});
