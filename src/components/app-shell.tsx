"use client";

import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CloudOff,
  Clock,
  Eye,
  EyeOff,
  Home,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { syncBrowserPushSubscriptionSilently } from "@/lib/push-client";
import { cn } from "@/lib/utils";
import { useHideAmounts } from "./hide-amounts-provider";
import { useOfflineQueue } from "./offline-provider";
import { QuickEntrySheet } from "./quick-entry-sheet";

const NAV_ITEMS = [
  { href: "/", key: "home", icon: Home },
  { href: "/activity", key: "activity", icon: Activity },
  { href: "/plan", key: "plan", icon: CalendarClock },
  { href: "/insights", key: "insights", icon: BarChart3 },
  { href: "/more", key: "more", icon: MoreHorizontal },
] as const;

function QuickEntryDeepLink({ onOpen }: { onOpen: () => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (searchParams.get("quickEntry") !== "1") return;
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("quickEntry");
    const nextQuery = nextParams.toString();
    const cleanUrl = nextQuery ? `${pathname}?${nextQuery}` : pathname;
    const currentState =
      window.history.state && typeof window.history.state === "object"
        ? { ...window.history.state }
        : {};
    delete currentState.quickEntrySheet;
    window.history.replaceState(currentState, "", cleanUrl);
    onOpen();
  }, [searchParams, pathname, onOpen]);

  return null;
}

export function AppShell({
  children,
  todayIso,
}: {
  children: ReactNode;
  todayIso: string;
}) {
  const pathname = usePathname();
  const tApp = useTranslations("app");
  const tNav = useTranslations("nav");
  const tHeader = useTranslations("header");
  const { hideAmounts, isUpdating, toggleHideAmounts } = useHideAmounts();
  const { isOnline, pendingCount, attentionCount, openQueueModal } =
    useOfflineQueue();
  const [quickEntryOpen, setQuickEntryOpen] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quickEntryOpenRef = useRef(false);

  // On mount, clear any stale sheet marker left behind by a reload while open.
  useEffect(() => {
    if (window.history.state?.quickEntrySheet) {
      const nextState = { ...window.history.state };
      delete nextState.quickEntrySheet;
      window.history.replaceState(nextState, "");
    }
  }, []);

  const openQuickEntry = useCallback(() => {
    if (quickEntryOpenRef.current) return;
    quickEntryOpenRef.current = true;
    setQuickEntryOpen(true);
    if (!window.history.state?.quickEntrySheet) {
      window.history.pushState(
        { ...(window.history.state ?? {}), quickEntrySheet: true },
        "",
      );
    }
  }, []);

  const closeQuickEntry = useCallback(() => {
    if (!quickEntryOpenRef.current) return;
    quickEntryOpenRef.current = false;
    setQuickEntryOpen(false);
    if (window.history.state?.quickEntrySheet) {
      window.history.back();
    }
  }, []);

  // Browser Back while Quick Entry sheet is open closes the sheet and stays on the same page.
  useEffect(() => {
    const handlePopState = () => {
      if (quickEntryOpenRef.current && !window.history.state?.quickEntrySheet) {
        quickEntryOpenRef.current = false;
        setQuickEntryOpen(false);
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  // C7: Silently register a rotated browser push subscription if permission is granted.
  useEffect(() => {
    void syncBrowserPushSubscriptionSilently();
  }, []);

  const announcePolite = useCallback((message: string) => {
    setLiveAnnouncement("");
    requestAnimationFrame(() => {
      setLiveAnnouncement(message);
    });
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
    }
    clearTimerRef.current = setTimeout(() => {
      setLiveAnnouncement("");
    }, 5000);
  }, []);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground md:flex-row">
      {/* Side navigation on wide screens */}
      <aside className="hidden md:flex md:w-60 md:shrink-0 md:flex-col md:border-e md:border-border md:bg-card/40">
        <div className="flex h-16 items-center px-6">
          <Link
            href="/"
            className="text-base font-semibold tracking-tight text-foreground"
          >
            {tApp("name")}
          </Link>
        </div>
        <div className="px-3 pb-2">
          <Button
            type="button"
            className="min-h-11 w-full justify-center gap-2"
            onClick={openQuickEntry}
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{tNav("quickAdd")}</span>
          </Button>
        </div>
        <nav
          aria-label={tNav("primaryLabel")}
          className="flex flex-1 flex-col gap-1 px-3 py-3"
        >
          {NAV_ITEMS.map(({ href, key, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{tNav(key)}</span>
              </Link>
            );
          })}
        </nav>
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-border bg-background/85 px-4 backdrop-blur md:justify-end md:px-8">
          <Link
            href="/"
            className="text-base font-semibold tracking-tight text-foreground md:hidden"
          >
            {tApp("name")}
          </Link>
          <div className="flex items-center gap-2">
            {!isOnline ? (
              <span
                role="status"
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
              >
                <CloudOff className="size-3.5" aria-hidden="true" />
                <span>{tHeader("offlineBadge")}</span>
              </span>
            ) : null}

            {attentionCount > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openQueueModal}
                className="gap-1.5 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
              >
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                <span>
                  {tHeader("needsAttentionBadge", { count: attentionCount })}
                </span>
              </Button>
            ) : pendingCount > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openQueueModal}
                className="gap-1.5 text-xs text-muted-foreground"
              >
                <Clock className="size-3.5" aria-hidden="true" />
                <span>
                  {tHeader("pendingSyncBadge", { count: pendingCount })}
                </span>
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={toggleHideAmounts}
              disabled={isUpdating}
              aria-pressed={hideAmounts}
              aria-label={
                hideAmounts ? tHeader("showAmounts") : tHeader("hideAmounts")
              }
              className="gap-2 text-muted-foreground hover:text-foreground"
            >
              {hideAmounts ? (
                <Eye className="size-4" aria-hidden="true" />
              ) : (
                <EyeOff className="size-4" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {hideAmounts ? tHeader("showAmounts") : tHeader("hideAmounts")}
              </span>
            </Button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-8 pb-[calc(10rem+env(safe-area-inset-bottom,0px))] md:px-8 md:py-10">
          {children}
        </main>
      </div>

      {/* Prominent floating Add button on narrow screens */}
      <Button
        type="button"
        size="icon"
        aria-label={tNav("quickAdd")}
        onClick={openQuickEntry}
        className="fixed end-4 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-30 size-14 rounded-full shadow-lg md:hidden"
      >
        <Plus className="size-6" aria-hidden="true" />
      </Button>

      {/* Bottom navigation on narrow screens */}
      <nav
        aria-label={tNav("primaryLabel")}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur md:hidden"
      >
        <ul className="grid grid-cols-5">
          {NAV_ITEMS.map(({ href, key, icon: Icon }) => {
            const active = isActive(href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-5" aria-hidden="true" />
                  <span>{tNav(key)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <Suspense fallback={null}>
        <QuickEntryDeepLink onOpen={openQuickEntry} />
      </Suspense>

      <QuickEntrySheet
        open={quickEntryOpen}
        todayIso={todayIso}
        onClose={closeQuickEntry}
        onAnnounce={announcePolite}
      />

      {/* Persistent polite live region & subtle status toast that outlives closing sheets */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          "pointer-events-none fixed inset-x-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] z-40 flex justify-center md:inset-x-auto md:end-6 md:bottom-6",
          !liveAnnouncement && "sr-only",
        )}
      >
        {liveAnnouncement ? (
          <span className="rounded-full border border-border bg-card px-4 py-2 text-xs font-medium text-foreground shadow-md">
            {liveAnnouncement}
          </span>
        ) : null}
      </div>
    </div>
  );
}
