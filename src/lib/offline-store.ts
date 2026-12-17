"use client";

import {
  compareQueuedEntries,
  type QueuedTransactionEntry,
} from "@/domain/offline-queue";
import type { ApiAccountOption, ApiCategory } from "@/lib/api-types";

export const EXPECTED_USER_ID_HEADER = "x-expected-user-id";

const DB_NAME = "pocket-assist-offline";
const DB_VERSION = 2;
const QUEUE_STORE = "queue";
const CACHE_STORE = "quick_entry_cache";
const META_STORE = "meta";
const LAST_VERIFIED_USER_KEY = "last_verified_user";
const SESSION_CHANNEL_NAME = "pocket-assist-session";

export interface LastVerifiedUserMeta {
  key: typeof LAST_VERIFIED_USER_KEY;
  userId: string;
  email: string;
  name: string;
  updatedAt: string;
}

export interface QuickEntryOfflineCache {
  userId: string;
  userEmail: string;
  userName: string;
  timezone: string;
  updatedAt: string;
  homeCurrency: string;
  accounts: ApiAccountOption[];
  categories: ApiCategory[];
  quickEntryIds: string[];
  lastUsedAccountId: string | null;
  safeToSpendMinor: number | null;
  safeToSpendUpdatedAt: string | null;
  incomplete: boolean;
}

export type SessionBroadcastMessage =
  | { type: "sign_out"; userId: string | null }
  | { type: "user_changed"; userId: string };

let localSeqCounter = 0;

function nextSequenceNumber(): number {
  localSeqCounter = (localSeqCounter + 1) % 1000;
  return Date.now() * 1000 + localSeqCounter;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // O2: Upgrade queue store to composite keyPath ["userId", "id"].
      if (db.objectStoreNames.contains(QUEUE_STORE)) {
        const existingTx = request.transaction;
        const existingStore = existingTx?.objectStore(QUEUE_STORE);
        const keyPath = existingStore?.keyPath;
        const isComposite =
          Array.isArray(keyPath) &&
          keyPath.length === 2 &&
          keyPath[0] === "userId" &&
          keyPath[1] === "id";
        if (!isComposite) {
          db.deleteObjectStore(QUEUE_STORE);
          const store = db.createObjectStore(QUEUE_STORE, {
            keyPath: ["userId", "id"],
          });
          store.createIndex("by_user", "userId", { unique: false });
        }
      } else {
        const store = db.createObjectStore(QUEUE_STORE, {
          keyPath: ["userId", "id"],
        });
        store.createIndex("by_user", "userId", { unique: false });
      }

      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        db.createObjectStore(CACHE_STORE, { keyPath: "userId" });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(req.error ?? new Error("IndexedDB request failed"));
        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error("IndexedDB transaction failed"));
        };
      }),
  );
}

export async function listOfflineEntriesForUser(
  userId: string,
): Promise<QueuedTransactionEntry[]> {
  try {
    const db = await openDb();
    return await new Promise<QueuedTransactionEntry[]>((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, "readonly");
      const index = tx.objectStore(QUEUE_STORE).index("by_user");
      const req = index.getAll(IDBKeyRange.only(userId));
      req.onsuccess = () => {
        const rows = (req.result as QueuedTransactionEntry[]) ?? [];
        rows.sort(compareQueuedEntries);
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function putOfflineEntry(
  entry: QueuedTransactionEntry,
): Promise<void> {
  const withSeq: QueuedTransactionEntry = {
    ...entry,
    seq: entry.seq ?? nextSequenceNumber(),
  };
  await runTx(QUEUE_STORE, "readwrite", (store) => store.put(withSeq));
}

export async function deleteOfflineEntry(
  userId: string,
  id: string,
): Promise<void> {
  await runTx(QUEUE_STORE, "readwrite", (store) => store.delete([userId, id]));
}

/**
 * O2: Atomically updates a single queued entry by composite key `(userId, id)`
 * ONLY if it still exists. Never resurrects an entry that was discarded or
 * cleared during an in-flight replay.
 */
export async function updateOfflineEntryIfPresent(
  userId: string,
  id: string,
  updater: (existing: QueuedTransactionEntry) => QueuedTransactionEntry,
): Promise<boolean> {
  const db = await openDb();
  return new Promise<boolean>((resolve, reject) => {
    let updated = false;
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    const store = tx.objectStore(QUEUE_STORE);
    const getReq = store.get([userId, id]);
    getReq.onsuccess = () => {
      const existing = getReq.result as QueuedTransactionEntry | undefined;
      if (!existing) {
        updated = false;
        return;
      }
      const next = updater(existing);
      store.put(next);
      updated = true;
    };
    getReq.onerror = () =>
      reject(getReq.error ?? new Error("IndexedDB read failed"));
    tx.oncomplete = () => {
      db.close();
      resolve(updated);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB update failed"));
    };
  });
}

/**
 * O4: Clears all queued entries for `userId`. Surfaces errors instead of
 * swallowing them so sign-out cleanup failures are reported.
 */
export async function clearOfflineEntriesForUser(
  userId: string,
): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    const store = tx.objectStore(QUEUE_STORE);
    const index = store.index("by_user");
    const keyReq = index.getAllKeys(IDBKeyRange.only(userId));
    keyReq.onsuccess = () => {
      for (const key of keyReq.result) {
        store.delete(key);
      }
    };
    keyReq.onerror = () =>
      reject(keyReq.error ?? new Error("IndexedDB key lookup failed"));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB clear failed"));
    };
  });
}

export async function saveQuickEntryCache(
  cache: QuickEntryOfflineCache,
): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([CACHE_STORE, META_STORE], "readwrite");
      tx.objectStore(CACHE_STORE).put(cache);
      const meta: LastVerifiedUserMeta = {
        key: LAST_VERIFIED_USER_KEY,
        userId: cache.userId,
        email: cache.userEmail,
        name: cache.userName,
        updatedAt: cache.updatedAt,
      };
      tx.objectStore(META_STORE).put(meta);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error("IndexedDB cache write failed"));
      };
    });
  } catch {
    // Ignore storage quota / private mode errors during background cache seeding
  }
}

export async function loadQuickEntryCache(
  userId: string,
): Promise<QuickEntryOfflineCache | null> {
  try {
    const result = await runTx<QuickEntryOfflineCache | undefined>(
      CACHE_STORE,
      "readonly",
      (store) => store.get(userId),
    );
    if (!result || result.userId !== userId) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

export async function loadLastVerifiedUser(): Promise<LastVerifiedUserMeta | null> {
  try {
    const result = await runTx<LastVerifiedUserMeta | undefined>(
      META_STORE,
      "readonly",
      (store) => store.get(LAST_VERIFIED_USER_KEY),
    );
    return result ?? null;
  } catch {
    return null;
  }
}

/**
 * O4: Clears cached options for `userId` and removes the last-verified-user
 * pointer if it belongs to `userId`. Surfaces errors instead of swallowing them.
 */
export async function clearQuickEntryCache(userId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([CACHE_STORE, META_STORE], "readwrite");
    tx.objectStore(CACHE_STORE).delete(userId);
    const metaStore = tx.objectStore(META_STORE);
    const metaReq = metaStore.get(LAST_VERIFIED_USER_KEY);
    metaReq.onsuccess = () => {
      const existing = metaReq.result as LastVerifiedUserMeta | undefined;
      if (existing && existing.userId === userId) {
        metaStore.delete(LAST_VERIFIED_USER_KEY);
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB cache clear failed"));
    };
  });
}

/**
 * O1: BroadcastChannel helper so sign-out or another user signing in makes
 * other open tabs reload immediately.
 */
export function broadcastSessionEvent(message: SessionBroadcastMessage): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(SESSION_CHANNEL_NAME);
    channel.postMessage(message);
    channel.close();
  } catch {
    // Non-fatal in restricted browsing modes
  }
}

export function subscribeSessionEvents(
  handler: (message: SessionBroadcastMessage) => void,
): () => void {
  if (typeof BroadcastChannel === "undefined") {
    return () => {};
  }
  try {
    const channel = new BroadcastChannel(SESSION_CHANNEL_NAME);
    const onMessage = (event: MessageEvent<SessionBroadcastMessage>) => {
      if (event.data && typeof event.data.type === "string") {
        handler(event.data);
      }
    };
    channel.addEventListener("message", onMessage);
    return () => {
      channel.removeEventListener("message", onMessage);
      channel.close();
    };
  } catch {
    return () => {};
  }
}

const inMemoryReplayLocks = new Set<string>();
const FALLBACK_LOCK_TTL_MS = 30_000;

/**
 * O2: Cross-tab exclusive replay lock using the Web Locks API when available,
 * with a safe in-memory + localStorage lease fallback when unavailable.
 */
export async function withReplayLock<T>(
  userId: string,
  fn: () => Promise<T>,
): Promise<T | null> {
  const lockName = `pocket-assist-replay:${userId}`;

  if (
    typeof navigator !== "undefined" &&
    "locks" in navigator &&
    typeof navigator.locks?.request === "function"
  ) {
    return navigator.locks.request(
      lockName,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return null;
        return fn();
      },
    );
  }

  // Fallback when Web Locks API is unavailable.
  if (inMemoryReplayLocks.has(lockName)) {
    return null;
  }

  const storageKey = `pa_replay_lock_${userId}`;
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const now = Date.now();
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { token: string; expiresAt: number };
        if (parsed.expiresAt > now) {
          return null;
        }
      }
      localStorage.setItem(
        storageKey,
        JSON.stringify({ token, expiresAt: now + FALLBACK_LOCK_TTL_MS }),
      );
    }
  } catch {
    // Proceed with in-memory lock only if localStorage is unavailable
  }

  inMemoryReplayLocks.add(lockName);
  try {
    return await fn();
  } finally {
    inMemoryReplayLocks.delete(lockName);
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as { token: string };
          if (parsed.token === token) {
            localStorage.removeItem(storageKey);
          }
        }
      }
    } catch {
      // Ignore storage cleanup error
    }
  }
}
