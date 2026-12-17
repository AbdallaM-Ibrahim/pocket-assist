"use client";

import { AlertTriangle, Clock, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import {
  replayQueueEntries,
  type QueuedTransactionEntry,
  type ReplaySendOutcome,
} from "@/domain/offline-queue";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";
import {
  clearOfflineEntriesForUser,
  clearQuickEntryCache,
  deleteOfflineEntry,
  listOfflineEntriesForUser,
  putOfflineEntry,
  replaceUserOfflineEntries,
} from "@/lib/offline-store";

interface OfflineContextValue {
  userId: string;
  isOnline: boolean;
  entries: QueuedTransactionEntry[];
  pendingCount: number;
  attentionCount: number;
  replaying: boolean;
  enqueueEntry: (entry: QueuedTransactionEntry) => Promise<void>;
  triggerReplay: () => Promise<void>;
  discardEntry: (id: string) => Promise<void>;
  clearUserOfflineData: () => Promise<void>;
  openQueueModal: () => void;
}

const OfflineContext = createContext<OfflineContextValue | null>(null);

export function useOfflineQueue(): OfflineContextValue {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error("useOfflineQueue must be used within OfflineProvider");
  }
  return ctx;
}

async function sendQueuedTransaction(
  entry: QueuedTransactionEntry,
): Promise<ReplaySendOutcome> {
  try {
    const res = await fetch("/api/v1/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: entry.id,
        accountId: entry.accountId,
        type: entry.type,
        amountMinor: entry.amountMinor,
        categoryId: entry.categoryId,
        occurredOn: entry.occurredOn,
        note: entry.note,
      }),
    });

    if (res.ok || res.status === 410 || res.status === 401) {
      return { kind: "http", status: res.status };
    }

    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    return {
      kind: "http",
      status: res.status,
      errorMessage: body?.error,
    };
  } catch {
    return { kind: "network_error" };
  }
}

export function OfflineProvider({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const tHeader = useTranslations("header");
  const tOffline = useTranslations("offline");
  const tCommon = useTranslations("common");

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [entries, setEntries] = useState<QueuedTransactionEntry[]>([]);
  const [replaying, setReplaying] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] =
    useState<QueuedTransactionEntry | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const replayingRef = useRef(false);
  const wasOfflineRef = useRef(false);

  const announce = useCallback((msg: string) => {
    setStatusAnnouncement("");
    requestAnimationFrame(() => setStatusAnnouncement(msg));
  }, []);

  const refreshEntries = useCallback(async () => {
    const list = await listOfflineEntriesForUser(userId);
    setEntries(list);
    return list;
  }, [userId]);

  const triggerReplay = useCallback(async () => {
    if (replayingRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    const current = await listOfflineEntriesForUser(userId);
    const hasPending = current.some((e) => e.status === "pending");
    if (!hasPending) {
      setEntries(current);
      return;
    }

    replayingRef.current = true;
    setReplaying(true);
    try {
      const result = await replayQueueEntries({
        entries: current,
        userId,
        sendEntry: sendQueuedTransaction,
      });

      const userRemaining = result.remainingEntries.filter(
        (e) => e.userId === userId,
      );
      await replaceUserOfflineEntries(userId, userRemaining);
      setEntries(userRemaining);

      if (result.syncedIds.length > 0) {
        announce(tHeader("syncedNotice", { count: result.syncedIds.length }));
        notifyDataChanged();
        router.refresh();
      }
    } finally {
      replayingRef.current = false;
      setReplaying(false);
    }
  }, [userId, announce, tHeader, router]);

  // Register service worker ONLY in production builds on localhost or HTTPS.
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    const isAllowedOrigin =
      window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    if (!isAllowedOrigin) return;

    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // Non-fatal: app works normally without service worker
      });
  }, []);

  // Load queue on app open and replay if online.
  useEffect(() => {
    let cancelled = false;
    async function init() {
      const list = await listOfflineEntriesForUser(userId);
      if (cancelled) return;
      setEntries(list);
      if (
        list.some((e) => e.status === "pending") &&
        (typeof navigator === "undefined" || navigator.onLine)
      ) {
        void triggerReplay();
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [userId, triggerReplay]);

  // Track online/offline transitions and replay on `online` and after successful mutations.
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        announce(tHeader("onlineRestored"));
      }
      void triggerReplay();
    };
    const handleOffline = () => {
      setIsOnline(false);
      wasOfflineRef.current = true;
      announce(tHeader("offlineStatus"));
    };
    const handleDataChanged = () => {
      void triggerReplay();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener(DATA_CHANGED_EVENT, handleDataChanged);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener(DATA_CHANGED_EVENT, handleDataChanged);
    };
  }, [announce, tHeader, triggerReplay]);

  const enqueueEntry = useCallback(
    async (entry: QueuedTransactionEntry) => {
      await putOfflineEntry(entry);
      await refreshEntries();
    },
    [refreshEntries],
  );

  const discardEntry = useCallback(
    async (id: string) => {
      await deleteOfflineEntry(id);
      await refreshEntries();
    },
    [refreshEntries],
  );

  const clearUserOfflineData = useCallback(async () => {
    await Promise.all([
      clearOfflineEntriesForUser(userId),
      clearQuickEntryCache(userId),
    ]);
    setEntries([]);
  }, [userId]);

  const pendingCount = useMemo(
    () => entries.filter((e) => e.status === "pending").length,
    [entries],
  );
  const attentionCount = useMemo(
    () => entries.filter((e) => e.status === "needs_attention").length,
    [entries],
  );

  const value = useMemo<OfflineContextValue>(
    () => ({
      userId,
      isOnline,
      entries,
      pendingCount,
      attentionCount,
      replaying,
      enqueueEntry,
      triggerReplay,
      discardEntry,
      clearUserOfflineData,
      openQueueModal: () => setQueueModalOpen(true),
    }),
    [
      userId,
      isOnline,
      entries,
      pendingCount,
      attentionCount,
      replaying,
      enqueueEntry,
      triggerReplay,
      discardEntry,
      clearUserOfflineData,
    ],
  );

  return (
    <OfflineContext.Provider value={value}>
      {children}

      {/* Accessible live region for online/offline & sync announcements */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {statusAnnouncement}
      </div>

      {/* Pending / Needs Attention Queue Modal */}
      <ModalDialog
        open={queueModalOpen}
        onClose={() => {
          setEditingEntry(null);
          setQueueModalOpen(false);
        }}
        title={tOffline("queueTitle")}
        variant="sheet"
      >
        {editingEntry ? (
          <EditQueuedEntryForm
            entry={editingEntry}
            onCancel={() => setEditingEntry(null)}
            onSave={async (updated) => {
              await putOfflineEntry({
                ...updated,
                status: "pending",
                lastError: null,
                lastStatus: null,
              });
              setEditingEntry(null);
              await refreshEntries();
              void triggerReplay();
            }}
          />
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {tOffline("queueDescription")}
            </p>

            {entries.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {tOffline("queueEmpty")}
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {entries.map((entry) => (
                  <li key={entry.id} className="space-y-2 p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Amount
                            minorUnits={entry.amountMinor}
                            currency={entry.currency}
                          />
                          <span className="text-xs font-normal text-muted-foreground">
                            · {entry.occurredOn}
                          </span>
                        </div>
                        {entry.note ? (
                          <p className="text-xs text-muted-foreground">
                            {entry.note}
                          </p>
                        ) : null}
                      </div>

                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium">
                        {entry.status === "needs_attention" ? (
                          <>
                            <AlertTriangle
                              className="size-3 text-destructive"
                              aria-hidden="true"
                            />
                            <span className="text-destructive">
                              {tOffline("queueStatusAttention")}
                            </span>
                          </>
                        ) : (
                          <>
                            <Clock
                              className="size-3 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="text-muted-foreground">
                              {tOffline("queueStatusPending")}
                            </span>
                          </>
                        )}
                      </span>
                    </div>

                    {entry.lastError ? (
                      <p role="alert" className="text-xs text-destructive">
                        {entry.lastError}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {entry.status === "needs_attention" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingEntry(entry)}
                        >
                          {tOffline("queueEdit")}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void discardEntry(entry.id)}
                        className="gap-1 text-destructive hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{tOffline("queueDiscard")}</span>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              {pendingCount > 0 && isOnline ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={replaying}
                  onClick={() => void triggerReplay()}
                  className="gap-1.5"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  <span>{tOffline("queueRetryAll")}</span>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setQueueModalOpen(false)}
              >
                {tCommon("close")}
              </Button>
            </div>
          </div>
        )}
      </ModalDialog>
    </OfflineContext.Provider>
  );
}

function EditQueuedEntryForm({
  entry,
  onCancel,
  onSave,
}: {
  entry: QueuedTransactionEntry;
  onCancel: () => void;
  onSave: (updated: QueuedTransactionEntry) => Promise<void>;
}) {
  const tOffline = useTranslations("offline");
  const tQuick = useTranslations("quickEntry");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const digits = getCurrencyFractionDigits(entry.currency);
  const [amountStr, setAmountStr] = useState(() =>
    minorUnitsToDecimalString(entry.amountMinor, digits),
  );
  const [dateStr, setDateStr] = useState(entry.occurredOn);
  const [note, setNote] = useState(entry.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const parsedMinor = parseDecimalToMinorUnits(amountStr, entry.currency);
    if (!parsedMinor || parsedMinor <= 0) {
      setError(tQuick("validationAmount"));
      return;
    }
    setSaving(true);
    try {
      await onSave({
        ...entry,
        amountMinor: parsedMinor,
        occurredOn: dateStr,
        note: note.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-amount`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {tQuick("expense")} ({entry.currency})
        </label>
        <AmountInput
          id={`${idPrefix}-amount`}
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-date`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {tQuick("dateLabel")}
        </label>
        <Input
          id={`${idPrefix}-date`}
          type="date"
          value={dateStr}
          onChange={(e) => setDateStr(e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-note`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {tQuick("noteLabel")}
        </label>
        <Input
          id={`${idPrefix}-note`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tQuick("notePlaceholder")}
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {tCommon("cancel")}
        </Button>
        <Button type="submit" disabled={saving}>
          {tOffline("queueSaveRetry")}
        </Button>
      </div>
    </form>
  );
}
