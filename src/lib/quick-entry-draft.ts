import {
  parseStoredDraft,
  type QuickEntryDraft,
} from "@/domain/quick-entry-draft";

export type { QuickEntryDraft };

const DRAFT_PREFIX = "pa_quick_entry_draft_v1_";

function getDraftKey(userId: string): string {
  return `${DRAFT_PREFIX}${userId}`;
}

export function loadQuickEntryDraft(userId: string): QuickEntryDraft | null {
  if (typeof window === "undefined" || !userId) return null;
  try {
    const raw = window.sessionStorage.getItem(getDraftKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parseStoredDraft(parsed, () => crypto.randomUUID());
  } catch {
    return null;
  }
}

export function saveQuickEntryDraft(
  userId: string,
  draft: QuickEntryDraft,
): void {
  if (typeof window === "undefined" || !userId) return;
  if (draft.type !== "expense" && draft.type !== "income") return;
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
