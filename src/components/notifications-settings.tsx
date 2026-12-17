"use client";

import { ArrowLeft, Bell, BellOff, Send } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  MAX_BILLS_DAYS_BEFORE,
  MIN_BILLS_DAYS_BEFORE,
  type NotificationSettings,
} from "@/domain/notifications";
import type { ApiNotificationState, ApiPushDevice } from "@/lib/api-types";
import {
  findDeviceByEndpoint,
  getExistingPushSubscription,
  isIosDevice,
  isStandalonePwa,
  registerPushSubscriptionWithConflictRetry,
} from "@/lib/push-client";

type BrowserSupportState =
  | "checking"
  | "unsupported"
  | "ios_not_installed"
  | "denied"
  | "ready";

export function NotificationsSettings({
  initialState,
}: {
  initialState: ApiNotificationState;
}) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const baseId = useId();

  const [configured] = useState(initialState.configured);
  const [vapidPublicKey] = useState(initialState.vapidPublicKey);
  const [effectiveTimezone] = useState(initialState.effectiveTimezone);
  const [settings, setSettings] = useState<NotificationSettings>(
    initialState.settings,
  );
  const [devices, setDevices] = useState<ApiPushDevice[]>(initialState.devices);

  const [browserState, setBrowserState] =
    useState<BrowserSupportState>("checking");
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);

  const [togglingDevice, setTogglingDevice] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsNotice, setPrefsNotice] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/notifications", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as ApiNotificationState;
      setSettings(data.settings);
      setDevices(data.devices);
    } catch {
      // Non-fatal
    }
  }, []);

  // Inspect browser capability and existing subscription WITHOUT requesting permission.
  useEffect(() => {
    let cancelled = false;

    async function inspectBrowser() {
      if (typeof window === "undefined") return;

      if (isIosDevice() && !isStandalonePwa()) {
        if (!cancelled) setBrowserState("ios_not_installed");
        return;
      }

      const supported =
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window;
      if (!supported) {
        if (!cancelled) setBrowserState("unsupported");
        return;
      }

      if (Notification.permission === "denied") {
        if (!cancelled) setBrowserState("denied");
        return;
      }

      const existing = await getExistingPushSubscription();
      if (cancelled) return;
      setCurrentEndpoint(existing?.endpoint ?? null);
      setBrowserState("ready");
    }

    void inspectBrowser();
    return () => {
      cancelled = true;
    };
  }, []);

  const currentDevice = findDeviceByEndpoint(devices, currentEndpoint);
  const isThisDeviceSubscribed = currentDevice !== null;

  async function handleEnableDevice() {
    if (!configured || !vapidPublicKey) return;
    setDeviceError(null);
    setDeviceNotice(null);
    setTogglingDevice(true);

    try {
      // Request browser permission ONLY after explicit user action.
      const permission = await Notification.requestPermission();
      if (permission === "denied") {
        setBrowserState("denied");
        return;
      }
      if (permission !== "granted") {
        return;
      }

      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      });
      await navigator.serviceWorker.ready;

      const regResult = await registerPushSubscriptionWithConflictRetry(
        registration,
        vapidPublicKey,
      );

      if (!regResult.ok) {
        setDeviceError(regResult.error || t("subscribeError"));
        return;
      }

      setCurrentEndpoint(regResult.subscription.endpoint);
      setDeviceNotice(t("deviceEnabledStatus"));
      await refreshState();
    } catch {
      setDeviceError(t("subscribeError"));
    } finally {
      setTogglingDevice(false);
    }
  }

  async function handleDisableDevice() {
    setDeviceError(null);
    setDeviceNotice(null);
    setTogglingDevice(true);

    try {
      const sub = await getExistingPushSubscription();
      const matched = findDeviceByEndpoint(
        devices,
        sub?.endpoint ?? currentEndpoint,
      );

      if (matched) {
        const res = await fetch(
          `/api/v1/notifications/subscriptions/${encodeURIComponent(matched.id)}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 404) {
          setDeviceError(t("unsubscribeError"));
          return;
        }
      }

      if (sub) {
        await sub.unsubscribe().catch(() => {});
      }

      setCurrentEndpoint(null);
      setDeviceNotice(t("deviceDisabledStatus"));
      await refreshState();
    } catch {
      setDeviceError(t("unsubscribeError"));
    } finally {
      setTogglingDevice(false);
    }
  }

  async function handleSendTest() {
    setTestNotice(null);
    setTestError(null);
    setTesting(true);
    try {
      const thisDeviceId = currentDevice?.id ?? null;
      const res = await fetch("/api/v1/notifications/test", {
        method: "POST",
      });
      if (res.status === 429) {
        const headerVal = Number.parseInt(
          res.headers.get("Retry-After") ?? "",
          10,
        );
        const body = (await res.json().catch(() => null)) as {
          retryAfterSeconds?: number;
          error?: string;
        } | null;
        const seconds =
          Number.isFinite(headerVal) && headerVal > 0
            ? headerVal
            : typeof body?.retryAfterSeconds === "number" &&
                body.retryAfterSeconds > 0
              ? body.retryAfterSeconds
              : 30;
        setTestError(t("testRateLimited", { seconds }));
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setTestError(body?.error || t("testFailed"));
        return;
      }
      const data = (await res.json()) as {
        sent: number;
        failed: number;
        removed: number;
        removedDeviceIds?: string[];
      };
      const thisDeviceRemoved =
        thisDeviceId !== null &&
        Array.isArray(data.removedDeviceIds) &&
        data.removedDeviceIds.includes(thisDeviceId);

      if (data.sent === 0) {
        setTestError(
          thisDeviceRemoved
            ? t("testFailedThisDeviceRemoved")
            : t("testFailedNoDevices"),
        );
      } else {
        setTestNotice(t("testSent"));
      }
      if (thisDeviceRemoved) {
        setCurrentEndpoint(null);
      }
      await refreshState();
    } catch {
      setTestError(t("testFailed"));
    } finally {
      setTesting(false);
    }
  }

  async function handleSavePreferences(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPrefsNotice(null);
    setPrefsError(null);
    setSavingPrefs(true);

    try {
      const res = await fetch("/api/v1/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setPrefsError(body?.error || t("preferencesError"));
        return;
      }
      const data = (await res.json()) as { settings: NotificationSettings };
      setSettings(data.settings);
      setPrefsNotice(t("preferencesSaved"));
    } catch {
      setPrefsError(t("preferencesError"));
    } finally {
      setSavingPrefs(false);
    }
  }

  const formatDate = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link
          href="/more"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
          <span>{t("backToMore")}</span>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>

      {/* Server not configured state */}
      {!configured ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("notConfiguredTitle")}</CardTitle>
            <CardDescription>{t("notConfiguredBody")}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
          {/* Device subscription card */}
          <Card>
            <CardHeader>
              <CardTitle>{t("deviceCardTitle")}</CardTitle>
              <CardDescription>{t("deviceCardDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {browserState === "ios_not_installed" ? (
                <div
                  role="status"
                  className="rounded-xl border border-border bg-muted/40 p-4 text-sm"
                >
                  <p className="font-medium text-foreground">
                    {t("iosInstallTitle")}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {t("iosInstallBody")}
                  </p>
                </div>
              ) : browserState === "unsupported" ? (
                <div
                  role="status"
                  className="rounded-xl border border-border bg-muted/40 p-4 text-sm"
                >
                  <p className="font-medium text-foreground">
                    {t("unsupportedTitle")}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {t("unsupportedBody")}
                  </p>
                </div>
              ) : browserState === "denied" ? (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm"
                >
                  <p className="font-medium text-destructive">
                    {t("permissionDeniedTitle")}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {t("permissionDeniedBody")}
                  </p>
                </div>
              ) : browserState === "ready" ? (
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    {isThisDeviceSubscribed
                      ? t("deviceEnabledStatus")
                      : t("deviceDisabledStatus")}
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {isThisDeviceSubscribed ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleDisableDevice()}
                        disabled={togglingDevice}
                      >
                        <BellOff className="size-4" aria-hidden="true" />
                        <span>
                          {togglingDevice
                            ? t("disablingButton")
                            : t("disableButton")}
                        </span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => void handleEnableDevice()}
                        disabled={togglingDevice}
                      >
                        <Bell className="size-4" aria-hidden="true" />
                        <span>
                          {togglingDevice
                            ? t("enablingButton")
                            : t("enableButton")}
                        </span>
                      </Button>
                    )}

                    {devices.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleSendTest()}
                        disabled={testing}
                      >
                        <Send className="size-4" aria-hidden="true" />
                        <span>
                          {testing ? t("testingButton") : t("testButton")}
                        </span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {deviceNotice ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {deviceNotice}
                </p>
              ) : null}
              {deviceError ? (
                <p role="alert" className="text-sm text-destructive">
                  {deviceError}
                </p>
              ) : null}
              {testNotice ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {testNotice}
                </p>
              ) : null}
              {testError ? (
                <p role="alert" className="text-sm text-destructive">
                  {testError}
                </p>
              ) : null}
            </CardContent>
          </Card>

          {/* Notification preferences form */}
          <Card>
            <CardHeader>
              <CardTitle id={`${baseId}-prefs-heading`}>
                {t("preferencesTitle")}
              </CardTitle>
              <CardDescription>
                {t("preferencesDescription", { timezone: effectiveTimezone })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                aria-labelledby={`${baseId}-prefs-heading`}
                onSubmit={(e) => void handleSavePreferences(e)}
                className="space-y-6"
              >
                <fieldset className="space-y-5 border-0 p-0">
                  <legend className="sr-only">{t("preferencesTitle")}</legend>

                  {/* Daily check-in */}
                  <div className="space-y-3 rounded-xl border border-border p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-0.5">
                        <label
                          htmlFor={`${baseId}-check-in`}
                          className="text-sm font-medium text-foreground"
                        >
                          {t("checkInLabel")}
                        </label>
                        <p
                          id={`${baseId}-check-in-desc`}
                          className="text-xs text-muted-foreground"
                        >
                          {t("checkInDescription")}
                        </p>
                      </div>
                      <input
                        id={`${baseId}-check-in`}
                        name="notifyCheckIn"
                        type="checkbox"
                        role="switch"
                        checked={settings.notifyCheckIn}
                        aria-describedby={`${baseId}-check-in-desc`}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            notifyCheckIn: e.target.checked,
                          }))
                        }
                        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      />
                    </div>
                    {settings.notifyCheckIn ? (
                      <div className="flex flex-col gap-1.5 sm:max-w-xs">
                        <label
                          htmlFor={`${baseId}-check-in-time`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t("checkInTimeLabel")}
                        </label>
                        <input
                          id={`${baseId}-check-in-time`}
                          name="notifyCheckInTime"
                          type="time"
                          required
                          value={settings.notifyCheckInTime}
                          onChange={(e) =>
                            setSettings((prev) => ({
                              ...prev,
                              notifyCheckInTime: e.target.value,
                            }))
                          }
                          className="min-h-11 rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        />
                      </div>
                    ) : null}
                  </div>

                  {/* Bills, subscriptions, expected income */}
                  <div className="space-y-3 rounded-xl border border-border p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-0.5">
                        <label
                          htmlFor={`${baseId}-bills`}
                          className="text-sm font-medium text-foreground"
                        >
                          {t("billsLabel")}
                        </label>
                        <p
                          id={`${baseId}-bills-desc`}
                          className="text-xs text-muted-foreground"
                        >
                          {t("billsDescription")}
                        </p>
                      </div>
                      <input
                        id={`${baseId}-bills`}
                        name="notifyBills"
                        type="checkbox"
                        role="switch"
                        checked={settings.notifyBills}
                        aria-describedby={`${baseId}-bills-desc`}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            notifyBills: e.target.checked,
                          }))
                        }
                        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      />
                    </div>
                    {settings.notifyBills ? (
                      <div className="flex flex-col gap-1.5 sm:max-w-xs">
                        <label
                          htmlFor={`${baseId}-bills-days`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t("billsDaysBeforeLabel")}
                        </label>
                        <input
                          id={`${baseId}-bills-days`}
                          name="notifyBillsDaysBefore"
                          type="number"
                          inputMode="numeric"
                          min={MIN_BILLS_DAYS_BEFORE}
                          max={MAX_BILLS_DAYS_BEFORE}
                          step={1}
                          required
                          value={settings.notifyBillsDaysBefore}
                          onChange={(e) => {
                            const next = Number.parseInt(e.target.value, 10);
                            setSettings((prev) => ({
                              ...prev,
                              notifyBillsDaysBefore: Number.isNaN(next)
                                ? 0
                                : next,
                            }));
                          }}
                          className="min-h-11 rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        />
                      </div>
                    ) : null}
                  </div>

                  {/* Card payment due & certificates */}
                  <div className="flex items-start justify-between gap-4 rounded-xl border border-border p-4">
                    <div className="space-y-0.5">
                      <label
                        htmlFor={`${baseId}-card-due`}
                        className="text-sm font-medium text-foreground"
                      >
                        {t("cardDueLabel")}
                      </label>
                      <p
                        id={`${baseId}-card-due-desc`}
                        className="text-xs text-muted-foreground"
                      >
                        {t("cardDueDescription")}
                      </p>
                    </div>
                    <input
                      id={`${baseId}-card-due`}
                      name="notifyCardDue"
                      type="checkbox"
                      role="switch"
                      checked={settings.notifyCardDue}
                      aria-describedby={`${baseId}-card-due-desc`}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          notifyCardDue: e.target.checked,
                        }))
                      }
                      className="mt-0.5 size-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    />
                  </div>

                  {/* Weekly recap */}
                  <div className="space-y-3 rounded-xl border border-border p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-0.5">
                        <label
                          htmlFor={`${baseId}-weekly-recap`}
                          className="text-sm font-medium text-foreground"
                        >
                          {t("weeklyRecapLabel")}
                        </label>
                        <p
                          id={`${baseId}-weekly-recap-desc`}
                          className="text-xs text-muted-foreground"
                        >
                          {t("weeklyRecapDescription")}
                        </p>
                      </div>
                      <input
                        id={`${baseId}-weekly-recap`}
                        name="notifyWeeklyRecap"
                        type="checkbox"
                        role="switch"
                        checked={settings.notifyWeeklyRecap}
                        aria-describedby={`${baseId}-weekly-recap-desc`}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            notifyWeeklyRecap: e.target.checked,
                          }))
                        }
                        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      />
                    </div>
                    {settings.notifyWeeklyRecap ? (
                      <div className="flex flex-col gap-1.5 sm:max-w-xs">
                        <label
                          htmlFor={`${baseId}-weekly-recap-time`}
                          className="text-xs font-medium text-muted-foreground"
                        >
                          {t("weeklyRecapTimeLabel")}
                        </label>
                        <input
                          id={`${baseId}-weekly-recap-time`}
                          name="notifyWeeklyRecapTime"
                          type="time"
                          required
                          value={settings.notifyWeeklyRecapTime}
                          onChange={(e) =>
                            setSettings((prev) => ({
                              ...prev,
                              notifyWeeklyRecapTime: e.target.value,
                            }))
                          }
                          className="min-h-11 rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        />
                      </div>
                    ) : null}
                  </div>
                </fieldset>

                {prefsNotice ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {prefsNotice}
                  </p>
                ) : null}
                {prefsError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {prefsError}
                  </p>
                ) : null}

                <Button type="submit" disabled={savingPrefs}>
                  {savingPrefs ? t("savingPreferences") : t("savePreferences")}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Registered devices */}
          <Card>
            <CardHeader>
              <CardTitle>{t("devicesTitle")}</CardTitle>
              <CardDescription>{t("devicesDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              {devices.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("noDevices")}
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {devices.map((device) => {
                    const isCurrent = currentDevice?.id === device.id;
                    return (
                      <li
                        key={device.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {device.userAgentLabel}
                            </span>
                            {isCurrent ? (
                              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {t("thisDeviceBadge")}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {device.lastSuccessAt
                              ? t("lastDelivered", {
                                  date: formatDate(device.lastSuccessAt),
                                })
                              : t("neverDelivered")}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
