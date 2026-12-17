export interface QuickEntryDraft {
  type: "expense" | "income" | "transfer";
  amountInput: string;
  accountId: string;
  selectedCategoryId: string;
  dateStr: string;
  note: string;
}

const DRAFT_PREFIX = "pa_quick_entry_draft_v1_";

function getDraftKey(userId: string): string {
  return `${DRAFT_PREFIX}${userId}`;
}

export function loadQuickEntryDraft(userId: string): QuickEntryDraft | null {
  if (typeof window === "undefined" || !userId) return null;
  try {
    const raw = window.sessionStorage.getItem(getDraftKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<QuickEntryDraft> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const type =
      parsed.type === "expense" ||
      parsed.type === "income" ||
      parsed.type === "transfer"
        ? parsed.type
        : "expense";
    return {
      type,
      amountInput: typeof parsed.amountInput === "string" ? parsed.amountInput : "",
      accountId: typeof parsed.accountId === "string" ? parsed.accountId : "",
      selectedCategoryId:
        typeof parsed.selectedCategoryId === "string"
          ? parsed.selectedCategoryId
          : "",
      dateStr: typeof parsed.dateStr === "string" ? parsed.dateStr : "",
      note: typeof parsed.note === "string" ? parsed.note : "",
    };
  } catch {
    return null;
  }
}

export function saveQuickEntryDraft(
  userId: string,
  draft: QuickEntryDraft,
): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    window.sessionStorage.setItem(getDraftKey(userId), JSON.stringify(draft));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function clearQuickEntryDraft(userId?: string): void {
  if (typeof window === "undefined") return;
  try {
    if (userId) {
      window.sessionStorage.removeItem(getDraftKey(userId));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith(DRAFT_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}
