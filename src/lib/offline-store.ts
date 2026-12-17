"use client";

import type { QueuedTransactionEntry } from "@/domain/offline-queue";
import type { ApiAccountOption, ApiCategory } from "@/lib/api-types";

const DB_NAME = "pocket-assist-offline";
const DB_VERSION = 1;
const QUEUE_STORE = "queue";
const CACHE_STORE = "quick_entry_cache";

export interface QuickEntryOfflineCache {
  userId: string;
  updatedAt: string;
  homeCurrency: string;
  todayIso: string;
  accounts: ApiAccountOption[];
  categories: ApiCategory[];
  quickEntryIds: string[];
  lastUsedAccountId: string | null;
  safeToSpendMinor: number | null;
  incomplete: boolean;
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
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        const store = db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
        store.createIndex("by_user", "userId", { unique: false });
      }
      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        db.createObjectStore(CACHE_STORE, { keyPath: "userId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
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
        req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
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
        rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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
  await runTx(QUEUE_STORE, "readwrite", (store) => store.put(entry));
}

export async function deleteOfflineEntry(id: string): Promise<void> {
  await runTx(QUEUE_STORE, "readwrite", (store) => store.delete(id));
}

export async function replaceUserOfflineEntries(
  userId: string,
  entries: readonly QueuedTransactionEntry[],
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
      for (const entry of entries) {
        if (entry.userId === userId) {
          store.put(entry);
        }
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB replace failed"));
    };
  });
}

export async function clearOfflineEntriesForUser(
  userId: string,
): Promise<void> {
  try {
    await replaceUserOfflineEntries(userId, []);
  } catch {
    // Ignore when IndexedDB is unavailable
  }
}

export async function saveQuickEntryCache(
  cache: QuickEntryOfflineCache,
): Promise<void> {
  try {
    await runTx(CACHE_STORE, "readwrite", (store) => store.put(cache));
  } catch {
    // Ignore storage quota / private mode errors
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
    return result ?? null;
  } catch {
    return null;
  }
}

export async function clearQuickEntryCache(userId: string): Promise<void> {
  try {
    await runTx(CACHE_STORE, "readwrite", (store) => store.delete(userId));
  } catch {
    // Ignore
  }
}
