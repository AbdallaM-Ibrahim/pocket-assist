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
  status: OfflineQueueEntryStatus;
  lastError: string | null;
  lastStatus: number | null;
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
      errorMessage: string;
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
 * - 400 / 409: validation or conflict -> keep and surface in "needs attention"
 * - 401: unauthenticated -> stop replay until sign-in
 * - network error / 5xx / other -> keep pending and stop replay until next trigger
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

  if (status === 400 || status === 409) {
    return {
      action: "mark_attention",
      stopQueue: false,
      errorMessage: errorMessage?.trim() || `Request rejected (${status})`,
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
 * Pure FIFO queue replay state machine.
 * Replays only `"pending"` entries belonging to `userId` in `createdAt` order.
 * Entries already in `"needs_attention"` are preserved untouched.
 * Entries belonging to a different `userId` are NEVER sent.
 */
export async function replayQueueEntries(params: {
  entries: readonly QueuedTransactionEntry[];
  userId: string;
  sendEntry: (entry: QueuedTransactionEntry) => Promise<ReplaySendOutcome>;
}): Promise<ReplayQueueResult> {
  const ordered = [...params.entries].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );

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
