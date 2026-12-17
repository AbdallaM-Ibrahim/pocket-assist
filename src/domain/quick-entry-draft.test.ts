import { describe, expect, it } from "vitest";
import {
  createFreshEntryId,
  parseStoredDraft,
  prepareDraftForSave,
  resolveRestorableDraft,
} from "./quick-entry-draft";

describe("quick-entry-draft domain rules", () => {
  it("carries the client transaction id on save and keeps the same id on restore", () => {
    const saved = prepareDraftForSave({
      id: "11111111-1111-4111-8111-111111111111",
      type: "expense",
      amountInput: "42.50",
      accountId: "acc-1",
      selectedCategoryId: "cat-1",
      dateStr: "2026-04-10",
      note: "Lunch",
      todayIso: "2026-04-10",
    });

    expect(saved).not.toBeNull();
    expect(saved?.id).toBe("11111111-1111-4111-8111-111111111111");

    const parsed = parseStoredDraft(
      JSON.parse(JSON.stringify(saved)),
      () => "fallback-id",
    );
    expect(parsed?.id).toBe("11111111-1111-4111-8111-111111111111");

    const decision = resolveRestorableDraft({
      draft: parsed,
      queuedEntryIds: new Set(),
      todayIso: "2026-04-10",
    });
    expect(decision.status).toBe("restore");
    if (decision.status === "restore") {
      expect(decision.entryId).toBe("11111111-1111-4111-8111-111111111111");
      expect(decision.draft.id).toBe("11111111-1111-4111-8111-111111111111");
    }

    // A new entry after save/clear gets a new id distinct from the saved one.
    let seq = 0;
    const ids = [
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ];
    const nextId = createFreshEntryId(() => ids[seq++]!);
    expect(nextId).toBe("22222222-2222-4222-8222-222222222222");
    expect(nextId).not.toBe(saved?.id);
  });

  it("discards a draft silently when its id is already in the offline queue", () => {
    const decision = resolveRestorableDraft({
      draft: {
        id: "11111111-1111-4111-8111-111111111111",
        type: "expense",
        amountInput: "15",
        accountId: "acc-1",
        selectedCategoryId: "",
        dateStr: "2026-04-10",
        note: "Coffee",
      },
      queuedEntryIds: new Set(["11111111-1111-4111-8111-111111111111"]),
      todayIso: "2026-04-10",
    });

    expect(decision).toEqual({ status: "discard_queued" });
  });

  it("never writes a transfer draft and ignores any stored transfer draft", () => {
    const transferSaved = prepareDraftForSave({
      id: "11111111-1111-4111-8111-111111111111",
      type: "transfer",
      amountInput: "500",
      accountId: "acc-1",
      selectedCategoryId: "",
      dateStr: "2026-04-10",
      note: "Move to savings",
      todayIso: "2026-04-10",
    });
    expect(transferSaved).toBeNull();

    const parsedTransfer = parseStoredDraft(
      {
        id: "11111111-1111-4111-8111-111111111111",
        type: "transfer",
        amountInput: "500",
        accountId: "acc-1",
        selectedCategoryId: "",
        dateStr: "2026-04-10",
        note: "Move to savings",
      },
      () => "fallback-id",
    );
    expect(parsedTransfer).toBeNull();
  });

  it("keeps income drafts and ignores empty expense drafts", () => {
    const incomeSaved = prepareDraftForSave({
      id: "44444444-4444-4444-8444-444444444444",
      type: "income",
      amountInput: "200",
      accountId: "acc-1",
      selectedCategoryId: "cat-inc",
      dateStr: "2026-04-10",
      note: "",
      todayIso: "2026-04-10",
    });
    expect(incomeSaved).not.toBeNull();
    expect(incomeSaved?.type).toBe("income");

    const emptyExpense = prepareDraftForSave({
      id: "55555555-5555-4555-8555-555555555555",
      type: "expense",
      amountInput: "",
      accountId: "acc-1",
      selectedCategoryId: "",
      dateStr: "2026-04-10",
      note: "",
      todayIso: "2026-04-10",
    });
    expect(emptyExpense).toBeNull();
  });
});
