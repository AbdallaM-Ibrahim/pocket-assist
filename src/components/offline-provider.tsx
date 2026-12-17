"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { OfflineQueueModal } from "@/components/offline-queue-modal";
import { DEFAULT_TIMEZONE } from "@/domain/dates";
import {
  replayQueuePerEntry,
  type QueuedTransactionEntry,
  type ReplaySendOutcome,
} from "@/domain/offline-queue";
import type {
  ApiAccountOption,
  ApiCategory,
  ApiPlanSummary,
} from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";
import { closeOutstandingNotifications } from "@/lib/push-client";
import { clearQuickEntryDraft } from "@/lib/quick-entry-draft";
import {
  broadcastSessionEvent,
  clearOfflineEntriesForUser,
  clearQuickEntryCache,
  deleteOfflineEntry,
  EXPECTED_USER_ID_HEADER,
  listOfflineEntriesForUser,
  putOfflineEntry,
  saveQuickEntryCache,
  subscribeSessionEvents,
  updateOfflineEntryIfPresent,
  withReplayLock,
} from "@/lib/offline-store";

interface OfflineContextValue {
  userId: string;
  isOnline: boolean;
  entries: QueuedTransactionEntry[];
  pendingCount: number;
  attentionCount: number;
  replaying: boolean;
  verifySessionUser: () => Promise<"match" | "mismatch" | "offline">;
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

interface MeVerifyResponse {
  user: { id: string; email: string; name: string };
  settings: {
    homeCurrency: string;
    effectiveTimezone: string;
  };
}

async function fetchServerMe(): Promise<
  | { kind: "ok"; data: MeVerifyResponse }
  | { kind: "unauth" }
  | { kind: "offline" }
> {
  try {
    const res = await fetch("/api/v1/me", { cache: "no-store" });
    if (res.status === 401) return { kind: "unauth" };
    if (!res.ok) return { kind: "offline" };
    const data = (await res.json()) as MeVerifyResponse;
    return { kind: "ok", data };
  } catch {
    return { kind: "offline" };
  }
}

async function sendQueuedTransaction(
  entry: QueuedTransactionEntry,
): Promise<ReplaySendOutcome & { sessionMismatch?: boolean }> {
  try {
    const res = await fetch("/api/v1/transactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [EXPECTED_USER_ID_HEADER]: entry.userId,
      },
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
      code?: string;
    } | null;

    if (res.status === 409 && body?.code === "SESSION_USER_MISMATCH") {
      return {
        kind: "http",
        status: 401,
        sessionMismatch: true,
      };
    }

    return {
      kind: "http",
      status: res.status,
      errorMessage: body?.error,
    };
  } catch {
    return { kind: "network_error" };
  }
}

const BACKOFF_MS = [5_000, 15_000, 45_000, 120_000] as const;

export function OfflineProvider({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const tHeader = useTranslations("header");

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [entries, setEntries] = useState<QueuedTransactionEntry[]>([]);
  const [replaying, setReplaying] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const wasOfflineRef = useRef(false);
  const backoffStepRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signedOutRef = useRef(false);

  const announce = useCallback((msg: string) => {
    setStatusAnnouncement("");
    requestAnimationFrame(() => setStatusAnnouncement(msg));
  }, []);

  const reloadShellForMismatch = useCallback(() => {
    clearQuickEntryDraft(userId);
    void closeOutstandingNotifications();
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  }, [userId]);

  // O1: Verify current session user against server GET /api/v1/me.
  const verifySessionUser = useCallback(async (): Promise<
    "match" | "mismatch" | "offline"
  > => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return "offline";
    }
    const me = await fetchServerMe();
    if (me.kind === "offline") return "offline";
    if (me.kind === "unauth" || me.data.user.id !== userId) {
      if (me.kind === "ok") {
        broadcastSessionEvent({
          type: "user_changed",
          userId: me.data.user.id,
        });
      }
      reloadShellForMismatch();
      return "mismatch";
    }
    return "match";
  }, [userId, reloadShellForMismatch]);

  const refreshEntries = useCallback(async () => {
    const list = await listOfflineEntriesForUser(userId);
    setEntries(list);
    return list;
  }, [userId]);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const triggerReplay = useCallback(async () => {
    if (signedOutRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    // O2: Exclusive cross-tab replay lock via Web Locks API (with fallback).
    await withReplayLock(userId, async () => {
      const current = await listOfflineEntriesForUser(userId);
      const hasPending = current.some((e) => e.status === "pending");
      if (!hasPending) {
        setEntries(current);
        return;
      }

      // O1: Verify session user with server before replaying.
      const sessionStatus = await verifySessionUser();
      if (sessionStatus !== "match") {
        return;
      }

      clearRetryTimer();
      setReplaying(true);
      try {
        let sessionMismatched = false;

        const result = await replayQueuePerEntry({
          userId,
          listEntries: () => listOfflineEntriesForUser(userId),
          beforeSend: async () => {
            if (signedOutRef.current) return false;
            const check = await verifySessionUser();
            return check === "match";
          },
          sendEntry: async (entry) => {
            const out = await sendQueuedTransaction(entry);
            if (out.sessionMismatch) {
              sessionMismatched = true;
            }
            return out;
          },
          deleteEntry: (uid, id) => deleteOfflineEntry(uid, id),
          markAttentionIfPresent: (uid, id, errorMessage, status) =>
            updateOfflineEntryIfPresent(uid, id, (existing) => ({
              ...existing,
              status: "needs_attention",
              lastError: errorMessage,
              lastStatus: status,
            })),
        });

        if (sessionMismatched) {
          reloadShellForMismatch();
          return;
        }

        await refreshEntries();

        if (result.syncedIds.length > 0) {
          backoffStepRef.current = 0;
          announce(tHeader("syncedNotice", { count: result.syncedIds.length }));
          notifyDataChanged();
          router.refresh();
        }

        // O3: Retry transient errors (network, 429, 5xx) with backoff; pause on 401.
        if (result.stoppedReason === "transient") {
          const delay =
            BACKOFF_MS[Math.min(backoffStepRef.current, BACKOFF_MS.length - 1)];
          backoffStepRef.current = Math.min(
            backoffStepRef.current + 1,
            BACKOFF_MS.length - 1,
          );
          clearRetryTimer();
          retryTimerRef.current = setTimeout(() => {
            void triggerReplay();
          }, delay);
        } else if (result.stoppedReason === "completed") {
          backoffStepRef.current = 0;
        }
      } finally {
        setReplaying(false);
      }
    });
  }, [
    userId,
    verifySessionUser,
    clearRetryTimer,
    reloadShellForMismatch,
    refreshEntries,
    announce,
    tHeader,
    router,
  ]);

  // O5: Seed the option cache on EVERY authenticated shell load (after verifying session user).
  const seedOptionCache = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const me = await fetchServerMe();
    if (me.kind === "offline") return;
    if (me.kind === "unauth" || me.data.user.id !== userId) {
      reloadShellForMismatch();
      return;
    }

    try {
      const [accRes, catRes, txRes, planRes] = await Promise.all([
        fetch("/api/v1/accounts?view=options"),
        fetch("/api/v1/categories"),
        fetch("/api/v1/transactions?limit=1"),
        fetch("/api/v1/plan"),
      ]);
      if (!accRes.ok || !catRes.ok) return;

      const accData = (await accRes.json()) as {
        accounts: ApiAccountOption[];
        homeCurrency: string;
      };
      const catData = (await catRes.json()) as {
        categories: ApiCategory[];
        quickEntryIds: string[];
      };
      const txData = txRes.ok
        ? ((await txRes.json()) as { lastUsedAccountId: string | null })
        : { lastUsedAccountId: null };
      const planData = planRes.ok
        ? ((await planRes.json()) as ApiPlanSummary)
        : null;

      const nowIso = new Date().toISOString();
      await saveQuickEntryCache({
        userId: me.data.user.id,
        userEmail: me.data.user.email,
        userName: me.data.user.name,
        timezone: me.data.settings.effectiveTimezone || DEFAULT_TIMEZONE,
        updatedAt: nowIso,
        homeCurrency: accData.homeCurrency,
        accounts: accData.accounts,
        categories: catData.categories,
        quickEntryIds: catData.quickEntryIds,
        lastUsedAccountId: txData.lastUsedAccountId,
        safeToSpendMinor: planData?.safeToSpendMinor ?? null,
        safeToSpendUpdatedAt: planData ? nowIso : null,
        incomplete: planData?.incomplete ?? true,
      });
    } catch {
      // Non-fatal background seed
    }
  }, [userId, reloadShellForMismatch]);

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

  // O1: Announce active user to other tabs & reload on sign-out or different user sign-in.
  useEffect(() => {
    broadcastSessionEvent({ type: "user_changed", userId });
    return subscribeSessionEvents((msg) => {
      if (msg.type === "sign_out") {
        signedOutRef.current = true;
        clearRetryTimer();
        reloadShellForMismatch();
      } else if (msg.type === "user_changed" && msg.userId !== userId) {
        clearRetryTimer();
        reloadShellForMismatch();
      }
    });
  }, [userId, clearRetryTimer, reloadShellForMismatch]);

  // Seed option cache & load queue on app open, then replay if online.
  useEffect(() => {
    let cancelled = false;
    async function init() {
      void seedOptionCache();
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
      clearRetryTimer();
    };
  }, [userId, seedOptionCache, triggerReplay, clearRetryTimer]);

  // Track online/offline transitions and replay on `online` and after data changes.
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      backoffStepRef.current = 0;
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        announce(tHeader("onlineRestored"));
      }
      void seedOptionCache();
      void triggerReplay();
    };
    const handleOffline = () => {
      setIsOnline(false);
      wasOfflineRef.current = true;
      clearRetryTimer();
      announce(tHeader("offlineStatus"));
    };
    const handleDataChanged = () => {
      void seedOptionCache();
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
  }, [announce, tHeader, seedOptionCache, triggerReplay, clearRetryTimer]);

  const enqueueEntry = useCallback(
    async (entry: QueuedTransactionEntry) => {
      if (entry.userId !== userId) {
        reloadShellForMismatch();
        return;
      }
      // O1: When online, verify session user before queueing.
      if (typeof navigator !== "undefined" && navigator.onLine) {
        const status = await verifySessionUser();
        if (status === "mismatch") return;
      }
      await putOfflineEntry(entry);
      await refreshEntries();
    },
    [userId, verifySessionUser, reloadShellForMismatch, refreshEntries],
  );

  const discardEntry = useCallback(
    async (id: string) => {
      await deleteOfflineEntry(userId, id);
      await refreshEntries();
    },
    [userId, refreshEntries],
  );

  const clearUserOfflineData = useCallback(async () => {
    signedOutRef.current = true;
    clearRetryTimer();
    clearQuickEntryDraft(userId);
    await Promise.all([
      clearOfflineEntriesForUser(userId),
      clearQuickEntryCache(userId),
    ]);
    setEntries([]);
  }, [userId, clearRetryTimer]);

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
      verifySessionUser,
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
      verifySessionUser,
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

      <OfflineQueueModal
        open={queueModalOpen}
        userId={userId}
        isOnline={isOnline}
        entries={entries}
        pendingCount={pendingCount}
        replaying={replaying}
        onClose={() => setQueueModalOpen(false)}
        onSaveEdited={async (updated) => {
          await putOfflineEntry({
            ...updated,
            status: "pending",
            lastError: null,
            lastStatus: null,
          });
          await refreshEntries();
          void triggerReplay();
        }}
        onDiscard={discardEntry}
        onRetryAll={triggerReplay}
      />
    </OfflineContext.Provider>
  );
}
