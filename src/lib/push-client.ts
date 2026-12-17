"use client";

import { canonicalizePushEndpoint } from "@/domain/notifications";
import type { ApiNotificationState, ApiPushDevice } from "@/lib/api-types";

export function urlBase64ToUint8Array(
  base64String: string,
): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window
    .btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function extractPushSubscriptionKeys(sub: PushSubscription): {
  p256dh: string;
  auth: string;
} {
  const json = sub.toJSON();
  return {
    p256dh: json.keys?.p256dh || arrayBufferToBase64Url(sub.getKey("p256dh")),
    auth: json.keys?.auth || arrayBufferToBase64Url(sub.getKey("auth")),
  };
}

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ reports MacIntel with touch points
  return (
    navigator.platform === "MacIntel" &&
    typeof navigator.maxTouchPoints === "number" &&
    navigator.maxTouchPoints > 1
  );
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true
  );
}

export function detectDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Browser";
  const ua = navigator.userAgent || "";

  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua) && !/Chromium\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  let os = "";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (
    /iPad/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  ) {
    os = "iPad";
  } else if (/Android/i.test(ua)) os = "Android";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  return os ? `${browser} on ${os}` : browser;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return null;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export function findDeviceByEndpoint(
  devices: readonly ApiPushDevice[],
  rawEndpoint: string | null,
): ApiPushDevice | null {
  if (!rawEndpoint) return null;
  const canonical = canonicalizePushEndpoint(rawEndpoint) ?? rawEndpoint;
  return (
    devices.find(
      (d) =>
        d.endpoint === canonical ||
        (canonicalizePushEndpoint(d.endpoint) ?? d.endpoint) === canonical,
    ) ?? null
  );
}

/**
 * Closes any outstanding notifications shown by this origin's service worker.
 */
export async function closeOutstandingNotifications(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration || typeof registration.getNotifications !== "function") {
      return;
    }
    const notifications = await registration.getNotifications();
    for (const notification of notifications) {
      notification.close();
    }
  } catch {
    // Best-effort only
  }
}

async function postPushSubscription(
  sub: PushSubscription,
  userAgentLabel: string,
): Promise<Response> {
  const keys = extractPushSubscriptionKeys(sub);
  return fetch("/api/v1/notifications/subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      keys,
      userAgentLabel,
    }),
  });
}

/**
 * Registers a browser push subscription with the server.
 * On 409 (endpoint already owned by another account), unsubscribes the browser's
 * push subscription, creates a fresh one, and registers it once.
 */
export async function registerPushSubscriptionWithConflictRetry(
  registration: ServiceWorkerRegistration,
  vapidPublicKey: string,
  initialSub?: PushSubscription | null,
): Promise<
  | { ok: true; subscription: PushSubscription; device: ApiPushDevice }
  | { ok: false; error?: string }
> {
  const userAgentLabel = detectDeviceLabel();
  let sub = initialSub ?? (await registration.pushManager.getSubscription());
  if (!sub) {
    sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }

  let res = await postPushSubscription(sub, userAgentLabel);
  if (res.status === 409) {
    await sub.unsubscribe().catch(() => {});
    sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
    res = await postPushSubscription(sub, userAgentLabel);
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    return { ok: false, error: body?.error };
  }

  const data = (await res.json()) as { device: ApiPushDevice };
  return { ok: true, subscription: sub, device: data.device };
}

/**
 * Silent subscription rotation check on authenticated shell load (C7):
 * if permission is granted and the browser has a push subscription whose
 * endpoint is not among the user's registered devices, register it silently.
 */
export async function syncBrowserPushSubscriptionSilently(): Promise<void> {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return;
  }
  if (Notification.permission !== "granted") {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return;
    const sub = await registration.pushManager.getSubscription();
    if (!sub) return;

    const stateRes = await fetch("/api/v1/notifications", {
      cache: "no-store",
    });
    if (!stateRes.ok) return;
    const state = (await stateRes.json()) as ApiNotificationState;
    if (!state.configured || !state.vapidPublicKey) return;

    const existing = findDeviceByEndpoint(state.devices, sub.endpoint);
    if (existing) return;

    await registerPushSubscriptionWithConflictRetry(
      registration,
      state.vapidPublicKey,
      sub,
    );
  } catch {
    // Non-fatal background sync
  }
}

export interface SignOutDeviceSnapshot {
  subscription: PushSubscription;
  deviceId: string | null;
  serverDeleted: boolean;
  userAgentLabel: string;
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

/**
 * S7 Step 1: Before calling sign-out, remove this device's subscription on the
 * server by its device id (leaving the local browser subscription intact until
 * sign-out succeeds so we can re-register if sign-out fails).
 */
export async function detachCurrentDeviceBeforeSignOut(): Promise<SignOutDeviceSnapshot | null> {
  return withTimeout(
    (async (): Promise<SignOutDeviceSnapshot | null> => {
      try {
        const sub = await getExistingPushSubscription();
        if (!sub) return null;

        const stateRes = await fetch("/api/v1/notifications", {
          cache: "no-store",
        });
        if (!stateRes.ok) {
          return {
            subscription: sub,
            deviceId: null,
            serverDeleted: false,
            userAgentLabel: detectDeviceLabel(),
          };
        }
        const state = (await stateRes.json()) as ApiNotificationState;
        const device = findDeviceByEndpoint(state.devices, sub.endpoint);
        if (!device) {
          return {
            subscription: sub,
            deviceId: null,
            serverDeleted: false,
            userAgentLabel: detectDeviceLabel(),
          };
        }

        const delRes = await fetch(
          `/api/v1/notifications/subscriptions/${encodeURIComponent(device.id)}`,
          { method: "DELETE" },
        );
        return {
          subscription: sub,
          deviceId: device.id,
          serverDeleted: delRes.ok,
          userAgentLabel: device.userAgentLabel || detectDeviceLabel(),
        };
      } catch {
        return null;
      }
    })(),
    2500,
    null,
  );
}

/**
 * S7 Rollback: If sign-out fails after we deleted the device on the server,
 * re-register this browser's subscription on the server.
 */
export async function restoreDeviceAfterFailedSignOut(
  snapshot: SignOutDeviceSnapshot | null,
): Promise<void> {
  if (!snapshot || !snapshot.serverDeleted) return;
  await withTimeout(
    postPushSubscription(snapshot.subscription, snapshot.userAgentLabel)
      .then(() => undefined)
      .catch(() => undefined),
    2500,
    undefined,
  );
}

/**
 * S7 Complete: Only after sign-out succeeds, unsubscribe the local browser push
 * subscription and close any outstanding notifications.
 */
export async function finalizeDeviceAfterSignOut(
  snapshot: SignOutDeviceSnapshot | null,
): Promise<void> {
  await withTimeout(
    Promise.allSettled([
      snapshot ? snapshot.subscription.unsubscribe() : Promise.resolve(),
      closeOutstandingNotifications(),
    ]).then(() => undefined),
    2500,
    undefined,
  );
}
