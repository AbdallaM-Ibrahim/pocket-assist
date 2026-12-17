export type OfflineQueueEntryStatus = "pending" | "needs_attention";

export interface QueuedTransactionEntry {
  /** Client-generated UUID for idempotent create. */
  id: string;
  /** User id this entry belongs to (never replayed under another user). */
  userId: string;
  accountId: string;
  type: "expense" | "income";
  amountMinor: number;
  currency: string;
  categoryId: string | null;
  occurredOn: string;
  note: string | null;
  /** ISO timestamp used for FIFO replay ordering. */
  createdAt: string;
  /** Monotonic insertion sequence for deterministic ordering on equal timestamps. */
  seq?: number;
  status: OfflineQueueEntryStatus;
  lastError: string | null;
  lastStatus: number | null;
}

export function compareQueuedEntries(
  a: Pick<QueuedTransactionEntry, "createdAt" | "seq" | "id">,
  b: Pick<QueuedTransactionEntry, "createdAt" | "seq" | "id">,
): number {
  const byTime = a.createdAt.localeCompare(b.createdAt);
  if (byTime !== 0) return byTime;
  const bySeq = (a.seq ?? 0) - (b.seq ?? 0);
  if (bySeq !== 0) return bySeq;
  return a.id.localeCompare(b.id);
}

export type ReplaySendOutcome =
  | { kind: "http"; status: number; errorMessage?: string }
  | { kind: "network_error"; errorMessage?: string };

export type ReplayDecision =
  | { action: "remove"; stopQueue: false; synced: true; reason: "created_or_replayed" }
  | { action: "remove"; stopQueue: false; synced: false; reason: "deleted_elsewhere" }
  | {
      action: "mark_attention";
      stopQueue: false;
      errorMessage: string | null;
      status: number;
    }
  | {
      action: "keep_pending";
      stopQueue: true;
      reason: "auth_required" | "transient";
    };

/**
 * Pure response-code classifier for offline queue replay:
 * - 201 / 200: done (created or idempotent replay) -> remove from queue
 * - 410: deleted elsewhere -> drop from queue
 * - 400 / 404 / 409: permanent validation, missing reference, or conflict -> keep and surface in "needs attention", continue queue
 * - 401: unauthenticated -> stop replay until sign-in
 * - network error / 429 / 5xx / other -> keep pending and stop replay until next trigger with backoff
 */
export function classifyReplayOutcome(
  outcome: ReplaySendOutcome,
): ReplayDecision {
  if (outcome.kind === "network_error") {
    return {
      action: "keep_pending",
      stopQueue: true,
      reason: "transient",
    };
  }

  const { status, errorMessage } = outcome;

  if (status === 200 || status === 201) {
    return {
      action: "remove",
      stopQueue: false,
      synced: true,
      reason: "created_or_replayed",
    };
  }

  if (status === 410) {
    return {
      action: "remove",
      stopQueue: false,
      synced: false,
      reason: "deleted_elsewhere",
    };
  }

  if (status === 400 || status === 404 || status === 409) {
    const trimmed = errorMessage?.trim();
    return {
      action: "mark_attention",
      stopQueue: false,
      errorMessage: trimmed && trimmed.length > 0 ? trimmed : null,
      status,
    };
  }

  if (status === 401) {
    return {
      action: "keep_pending",
      stopQueue: true,
      reason: "auth_required",
    };
  }

  return {
    action: "keep_pending",
    stopQueue: true,
    reason: "transient",
  };
}

export interface ReplayQueueResult {
  remainingEntries: QueuedTransactionEntry[];
  syncedIds: string[];
  droppedIds: string[];
  attentionIds: string[];
  stoppedReason: "completed" | "auth_required" | "transient";
}

/**
 * Pure FIFO queue replay state machine (snapshot-based helper for tests).
 */
export async function replayQueueEntries(params: {
  entries: readonly QueuedTransactionEntry[];
  userId: string;
  sendEntry: (entry: QueuedTransactionEntry) => Promise<ReplaySendOutcome>;
}): Promise<ReplayQueueResult> {
  const ordered = [...params.entries].sort(compareQueuedEntries);

  const remainingEntries: QueuedTransactionEntry[] = [];
  const syncedIds: string[] = [];
  const droppedIds: string[] = [];
  const attentionIds: string[] = [];
  let stoppedReason: "completed" | "auth_required" | "transient" = "completed";

  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];

    // Never send another user's entry or an already-flagged entry.
    if (entry.userId !== params.userId || entry.status !== "pending") {
      remainingEntries.push(entry);
      continue;
    }

    if (stoppedReason !== "completed") {
      remainingEntries.push(entry);
      continue;
    }

    const outcome = await params.sendEntry(entry);
    const decision = classifyReplayOutcome(outcome);

    if (decision.action === "remove") {
      if (decision.synced) {
        syncedIds.push(entry.id);
      } else {
        droppedIds.push(entry.id);
      }
    } else if (decision.action === "mark_attention") {
      attentionIds.push(entry.id);
      remainingEntries.push({
        ...entry,
        status: "needs_attention",
        lastError: decision.errorMessage,
        lastStatus: decision.status,
      });
    } else {
      stoppedReason = decision.reason;
      remainingEntries.push(entry);
    }
  }

  return {
    remainingEntries,
    syncedIds,
    droppedIds,
    attentionIds,
    stoppedReason,
  };
}

export interface ReplayPerEntryResult {
  syncedIds: string[];
  droppedIds: string[];
  attentionIds: string[];
  stoppedReason: "completed" | "auth_required" | "transient" | "aborted";
}

/**
 * Per-entry FIFO replay driver: re-reads pending entries between iterations and
 * mutates each entry individually by (userId, id) key, so concurrent additions
 * are never lost and concurrent discards or sign-outs are never resurrected.
 */
export async function replayQueuePerEntry(params: {
  userId: string;
  listEntries: () => Promise<QueuedTransactionEntry[]>;
  beforeSend?: (entry: QueuedTransactionEntry) => Promise<boolean>;
  sendEntry: (entry: QueuedTransactionEntry) => Promise<ReplaySendOutcome>;
  deleteEntry: (userId: string, id: string) => Promise<void>;
  markAttentionIfPresent: (
    userId: string,
    id: string,
    errorMessage: string | null,
    status: number,
  ) => Promise<boolean>;
}): Promise<ReplayPerEntryResult> {
  const attemptedIds = new Set<string>();
  const syncedIds: string[] = [];
  const droppedIds: string[] = [];
  const attentionIds: string[] = [];
  let stoppedReason: "completed" | "auth_required" | "transient" | "aborted" =
    "completed";

  while (true) {
    const all = await params.listEntries();
    const pending = all
      .filter(
        (e) =>
          e.userId === params.userId &&
          e.status === "pending" &&
          !attemptedIds.has(e.id),
      )
      .sort(compareQueuedEntries);

    const entry = pending[0];
    if (!entry) {
      break;
    }

    attemptedIds.add(entry.id);

    if (params.beforeSend) {
      const canProceed = await params.beforeSend(entry);
      if (!canProceed) {
        stoppedReason = "aborted";
        break;
      }
    }

    const outcome = await params.sendEntry(entry);
    const decision = classifyReplayOutcome(outcome);

    if (decision.action === "remove") {
      await params.deleteEntry(params.userId, entry.id);
      if (decision.synced) {
        syncedIds.push(entry.id);
      } else {
        droppedIds.push(entry.id);
      }
    } else if (decision.action === "mark_attention") {
      const updated = await params.markAttentionIfPresent(
        params.userId,
        entry.id,
        decision.errorMessage,
        decision.status,
      );
      if (updated) {
        attentionIds.push(entry.id);
      }
    } else {
      stoppedReason = decision.reason;
      break;
    }
  }

  return {
    syncedIds,
    droppedIds,
    attentionIds,
    stoppedReason,
  };
}
