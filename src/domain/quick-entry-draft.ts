export type DraftEntryType = "expense" | "income";

export interface QuickEntryDraft {
  id: string;
  type: DraftEntryType;
  amountInput: string;
  accountId: string;
  selectedCategoryId: string;
  dateStr: string;
  note: string;
}

export interface QuickEntryDraftCandidate {
  id: string;
  type: "expense" | "income" | "transfer";
  amountInput: string;
  accountId: string;
  selectedCategoryId: string;
  dateStr: string;
  note: string;
  todayIso: string;
}

export type DraftRestoreDecision =
  | { status: "none" }
  | { status: "discard_queued" }
  | { status: "restore"; draft: QuickEntryDraft; entryId: string };

export function hasDraftContent(
  draft: Pick<
    QuickEntryDraft,
    "type" | "amountInput" | "selectedCategoryId" | "dateStr" | "note"
  >,
  todayIso: string,
): boolean {
  return (
    draft.amountInput.trim().length > 0 ||
    draft.note.trim().length > 0 ||
    draft.selectedCategoryId.length > 0 ||
    draft.type !== "expense" ||
    (draft.dateStr.length > 0 && draft.dateStr !== todayIso)
  );
}

/**
 * Prepares a draft for persistence.
 * - Transfers are never written to a draft (returns null).
 * - Empty/clean forms return null so any previous draft can be cleared.
 * - Expense and income drafts carry their client transaction id.
 */
export function prepareDraftForSave(
  candidate: QuickEntryDraftCandidate,
): QuickEntryDraft | null {
  if (candidate.type !== "expense" && candidate.type !== "income") {
    return null;
  }
  const id = candidate.id.trim();
  if (!id) {
    return null;
  }
  const draft: QuickEntryDraft = {
    id,
    type: candidate.type,
    amountInput: candidate.amountInput,
    accountId: candidate.accountId,
    selectedCategoryId: candidate.selectedCategoryId,
    dateStr: candidate.dateStr,
    note: candidate.note,
  };
  if (!hasDraftContent(draft, candidate.todayIso)) {
    return null;
  }
  return draft;
}

/**
 * Parses a stored draft object from sessionStorage.
 * - Ignores non-objects and any stored draft whose type is not expense/income
 *   (including legacy "transfer" drafts).
 * - Preserves the stored client transaction id; falls back to `generateId()`
 *   only for legacy drafts stored before ids were persisted.
 */
export function parseStoredDraft(
  raw: unknown,
  generateId: () => string,
): QuickEntryDraft | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const parsed = raw as Record<string, unknown>;
  if (parsed.type !== "expense" && parsed.type !== "income") {
    return null;
  }
  const rawId = typeof parsed.id === "string" ? parsed.id.trim() : "";
  const id = rawId.length > 0 ? rawId : generateId();

  return {
    id,
    type: parsed.type,
    amountInput:
      typeof parsed.amountInput === "string" ? parsed.amountInput : "",
    accountId: typeof parsed.accountId === "string" ? parsed.accountId : "",
    selectedCategoryId:
      typeof parsed.selectedCategoryId === "string"
        ? parsed.selectedCategoryId
        : "",
    dateStr: typeof parsed.dateStr === "string" ? parsed.dateStr : "",
    note: typeof parsed.note === "string" ? parsed.note : "",
  };
}

/**
 * Decides whether a loaded draft should be offered to the user:
 * - If an entry with the draft's id is already in the offline queue, discards silently.
 * - If the draft has no user content, returns "none".
 * - Otherwise restores the draft with its exact client transaction id.
 */
export function resolveRestorableDraft(params: {
  draft: QuickEntryDraft | null;
  queuedEntryIds: ReadonlySet<string>;
  todayIso: string;
}): DraftRestoreDecision {
  if (!params.draft) {
    return { status: "none" };
  }
  if (params.queuedEntryIds.has(params.draft.id)) {
    return { status: "discard_queued" };
  }
  if (!hasDraftContent(params.draft, params.todayIso)) {
    return { status: "none" };
  }
  return {
    status: "restore",
    draft: params.draft,
    entryId: params.draft.id,
  };
}

/**
 * Generates a fresh client transaction id for a new entry after save or clear.
 */
export function createFreshEntryId(generateId: () => string): string {
  return generateId();
}
