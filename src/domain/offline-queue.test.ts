import { describe, expect, it } from "vitest";
import {
  classifyReplayOutcome,
  replayQueueEntries,
  replayQueuePerEntry,
  type QueuedTransactionEntry,
  type ReplaySendOutcome,
} from "./offline-queue";

function makeEntry(
  overrides: Partial<QueuedTransactionEntry> & { id: string; createdAt: string },
): QueuedTransactionEntry {
  return {
    userId: "user-1",
    accountId: "acc-1",
    type: "expense",
    amountMinor: 1500,
    currency: "EGP",
    categoryId: "cat-1",
    occurredOn: "2026-03-15",
    note: null,
    status: "pending",
    lastError: null,
    lastStatus: null,
    ...overrides,
  };
}

describe("classifyReplayOutcome", () => {
  it("handles 201, 200, 410, 400, 409, 401, and network errors per spec", () => {
    expect(classifyReplayOutcome({ kind: "http", status: 201 })).toMatchObject({
      action: "remove",
      synced: true,
      stopQueue: false,
    });
    expect(classifyReplayOutcome({ kind: "http", status: 200 })).toMatchObject({
      action: "remove",
      synced: true,
      stopQueue: false,
    });
    expect(classifyReplayOutcome({ kind: "http", status: 410 })).toMatchObject({
      action: "remove",
      synced: false,
      reason: "deleted_elsewhere",
      stopQueue: false,
    });
    expect(
      classifyReplayOutcome({
        kind: "http",
        status: 400,
        errorMessage: "Archived account",
      }),
    ).toMatchObject({
      action: "mark_attention",
      stopQueue: false,
      status: 400,
      errorMessage: "Archived account",
    });
    expect(classifyReplayOutcome({ kind: "http", status: 404 })).toMatchObject({
      action: "mark_attention",
      stopQueue: false,
      status: 404,
      errorMessage: null,
    });
    expect(classifyReplayOutcome({ kind: "http", status: 409 })).toMatchObject({
      action: "mark_attention",
      stopQueue: false,
      status: 409,
    });
    expect(classifyReplayOutcome({ kind: "http", status: 429 })).toMatchObject({
      action: "keep_pending",
      stopQueue: true,
      reason: "transient",
    });
    expect(classifyReplayOutcome({ kind: "http", status: 401 })).toMatchObject({
      action: "keep_pending",
      stopQueue: true,
      reason: "auth_required",
    });
    expect(classifyReplayOutcome({ kind: "network_error" })).toMatchObject({
      action: "keep_pending",
      stopQueue: true,
      reason: "transient",
    });
  });
});

describe("replayQueueEntries", () => {
  it("replays FIFO, removes 201/200/410, flags 400/409, and isolates other users", async () => {
    const entries: QueuedTransactionEntry[] = [
      makeEntry({ id: "e3", createdAt: "2026-03-15T10:02:00.000Z" }),
      makeEntry({ id: "e1", createdAt: "2026-03-15T10:00:00.000Z" }),
      makeEntry({ id: "e2", createdAt: "2026-03-15T10:01:00.000Z" }),
      makeEntry({ id: "e4", createdAt: "2026-03-15T10:03:00.000Z" }),
      makeEntry({
        id: "other-user",
        userId: "user-2",
        createdAt: "2026-03-15T09:59:00.000Z",
      }),
    ];

    const sentOrder: string[] = [];
    const responses: Record<string, ReplaySendOutcome> = {
      e1: { kind: "http", status: 201 },
      e2: { kind: "http", status: 410 },
      e3: { kind: "http", status: 400, errorMessage: "Future date" },
      e4: { kind: "http", status: 200 },
    };

    const result = await replayQueueEntries({
      entries,
      userId: "user-1",
      sendEntry: async (entry) => {
        sentOrder.push(entry.id);
        return responses[entry.id];
      },
    });

    expect(sentOrder).toEqual(["e1", "e2", "e3", "e4"]);
    expect(result.syncedIds).toEqual(["e1", "e4"]);
    expect(result.droppedIds).toEqual(["e2"]);
    expect(result.attentionIds).toEqual(["e3"]);
    expect(result.stoppedReason).toBe("completed");
    expect(result.remainingEntries).toHaveLength(2);
    expect(result.remainingEntries[0].id).toBe("other-user");
    expect(result.remainingEntries[1]).toMatchObject({
      id: "e3",
      status: "needs_attention",
      lastStatus: 400,
      lastError: "Future date",
    });
  });

  it("stops immediately on 401 and keeps remaining pending entries", async () => {
    const entries: QueuedTransactionEntry[] = [
      makeEntry({ id: "e1", createdAt: "2026-03-15T10:00:00.000Z" }),
      makeEntry({ id: "e2", createdAt: "2026-03-15T10:01:00.000Z" }),
    ];
    const sent: string[] = [];

    const result = await replayQueueEntries({
      entries,
      userId: "user-1",
      sendEntry: async (entry) => {
        sent.push(entry.id);
        return { kind: "http", status: 401 };
      },
    });

    expect(sent).toEqual(["e1"]);
    expect(result.stoppedReason).toBe("auth_required");
    expect(result.remainingEntries.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(result.remainingEntries[0].status).toBe("pending");
  });
});

describe("replayQueuePerEntry (O2, O3)", () => {
  it("replays an entry added while another entry is in flight without losing it", async () => {
    const store = new Map<string, QueuedTransactionEntry>();
    const put = (e: QueuedTransactionEntry) => store.set(`${e.userId}:${e.id}`, e);
    put(makeEntry({ id: "e1", createdAt: "2026-03-15T10:00:00.000Z", seq: 1 }));

    const sent: string[] = [];
    const result = await replayQueuePerEntry({
      userId: "user-1",
      listEntries: async () => Array.from(store.values()),
      sendEntry: async (entry) => {
        sent.push(entry.id);
        if (entry.id === "e1") {
          // Concurrent enqueue while e1 is in flight!
          put(makeEntry({ id: "e2", createdAt: "2026-03-15T10:00:00.000Z", seq: 2 }));
        }
        return { kind: "http", status: 201 };
      },
      deleteEntry: async (userId, id) => {
        store.delete(`${userId}:${id}`);
      },
      markAttentionIfPresent: async (userId, id, errorMessage, status) => {
        const key = `${userId}:${id}`;
        const existing = store.get(key);
        if (!existing) return false;
        store.set(key, { ...existing, status: "needs_attention", lastError: errorMessage, lastStatus: status });
        return true;
      },
    });

    expect(sent).toEqual(["e1", "e2"]);
    expect(result.syncedIds).toEqual(["e1", "e2"]);
    expect(store.size).toBe(0);
  });

  it("never resurrects an entry discarded while in flight", async () => {
    const store = new Map<string, QueuedTransactionEntry>();
    const put = (e: QueuedTransactionEntry) => store.set(`${e.userId}:${e.id}`, e);
    put(makeEntry({ id: "e1", createdAt: "2026-03-15T10:00:00.000Z", seq: 1 }));
    put(makeEntry({ id: "e2", createdAt: "2026-03-15T10:01:00.000Z", seq: 2 }));

    const result = await replayQueuePerEntry({
      userId: "user-1",
      listEntries: async () => Array.from(store.values()),
      sendEntry: async (entry) => {
        if (entry.id === "e1") {
          // User discards e1 while request is in flight, and server returns 400.
          store.delete("user-1:e1");
          return { kind: "http", status: 400, errorMessage: "Bad account" };
        }
        return { kind: "http", status: 201 };
      },
      deleteEntry: async (userId, id) => {
        store.delete(`${userId}:${id}`);
      },
      markAttentionIfPresent: async (userId, id, errorMessage, status) => {
        const key = `${userId}:${id}`;
        const existing = store.get(key);
        if (!existing) return false;
        store.set(key, { ...existing, status: "needs_attention", lastError: errorMessage, lastStatus: status });
        return true;
      },
    });

    expect(result.attentionIds).toEqual([]);
    expect(result.syncedIds).toEqual(["e2"]);
    expect(store.has("user-1:e1")).toBe(false);
    expect(store.size).toBe(0);
  });

  it("marks 404 entry as needs_attention and continues to the next entry", async () => {
    const store = new Map<string, QueuedTransactionEntry>();
    const put = (e: QueuedTransactionEntry) => store.set(`${e.userId}:${e.id}`, e);
    put(makeEntry({ id: "e1", createdAt: "2026-03-15T10:00:00.000Z", seq: 1 }));
    put(makeEntry({ id: "e2", createdAt: "2026-03-15T10:01:00.000Z", seq: 2 }));

    const sent: string[] = [];
    const result = await replayQueuePerEntry({
      userId: "user-1",
      listEntries: async () => Array.from(store.values()),
      sendEntry: async (entry) => {
        sent.push(entry.id);
        if (entry.id === "e1") {
          return { kind: "http", status: 404, errorMessage: "Category not found" };
        }
        return { kind: "http", status: 201 };
      },
      deleteEntry: async (userId, id) => {
        store.delete(`${userId}:${id}`);
      },
      markAttentionIfPresent: async (userId, id, errorMessage, status) => {
        const key = `${userId}:${id}`;
        const existing = store.get(key);
        if (!existing) return false;
        store.set(key, { ...existing, status: "needs_attention", lastError: errorMessage, lastStatus: status });
        return true;
      },
    });

    expect(sent).toEqual(["e1", "e2"]);
    expect(result.attentionIds).toEqual(["e1"]);
    expect(result.syncedIds).toEqual(["e2"]);
    expect(store.get("user-1:e1")).toMatchObject({
      status: "needs_attention",
      lastStatus: 404,
      lastError: "Category not found",
    });
    expect(store.has("user-1:e2")).toBe(false);
  });
});
