"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import type { ApiCurrencyCatalogItem } from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface CurrenciesManagerProps {
  initialHomeCurrency: string;
  initialActiveCurrencies: string[];
  lockedCurrencies: string[];
  homeCurrencyLocked: boolean;
  catalog: ApiCurrencyCatalogItem[];
  fromFallback: boolean;
}

export function CurrenciesManager({
  initialHomeCurrency,
  initialActiveCurrencies,
  lockedCurrencies,
  homeCurrencyLocked,
  catalog,
  fromFallback,
}: CurrenciesManagerProps) {
  const router = useRouter();
  const t = useTranslations("currencies");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const [homeCurrency, setHomeCurrency] = useState(initialHomeCurrency);
  const [activeCurrencies, setActiveCurrencies] = useState<string[]>(
    initialActiveCurrencies,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const [pendingHomeCurrency, setPendingHomeCurrency] = useState<string | null>(
    null,
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lockedSet = useMemo(() => new Set(lockedCurrencies), [lockedCurrencies]);
  const activeSet = useMemo(() => new Set(activeCurrencies), [activeCurrencies]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? catalog.filter(
          (item) =>
            item.code.toLowerCase().includes(q) ||
            item.name.toLowerCase().includes(q),
        )
      : catalog;

    if (!q) {
      return [...list].sort((a, b) => {
        const aActive = activeSet.has(a.code) ? 0 : 1;
        const bActive = activeSet.has(b.code) ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return a.code.localeCompare(b.code);
      });
    }
    return list;
  }, [catalog, searchQuery, activeSet]);

  async function handleToggleCurrency(code: string, nextActive: boolean) {
    setError(null);
    setStatusMessage(null);
    if (!nextActive) {
      if (code === homeCurrency) {
        setError(t("errorHomeRequired"));
        return;
      }
      if (lockedSet.has(code)) {
        setError(t("errorInUse"));
        return;
      }
    }

    const nextList = nextActive
      ? Array.from(new Set([...activeCurrencies, code]))
      : activeCurrencies.filter((c) => c !== code);

    setSavingCode(code);
    try {
      const res = await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeCurrencies: nextList }),
      });

      if (!res.ok) {
        if (res.status === 409) {
          const data = (await res.json().catch(() => null)) as {
            code?: string;
          } | null;
          setError(
            data?.code === "HOME_CURRENCY_REQUIRED"
              ? t("errorHomeRequired")
              : t("errorInUse"),
          );
          return;
        }
        setError(tCommon("errorGeneric"));
        return;
      }

      const data = (await res.json()) as {
        settings: { activeCurrencies: string[]; homeCurrency: string };
      };
      setActiveCurrencies(data.settings.activeCurrencies);
      setHomeCurrency(data.settings.homeCurrency);
      notifyDataChanged();
      router.refresh();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSavingCode(null);
    }
  }

  async function confirmHomeCurrencyChange() {
    if (!pendingHomeCurrency || pendingHomeCurrency === homeCurrency) {
      setPendingHomeCurrency(null);
      return;
    }
    const nextHome = pendingHomeCurrency;
    setError(null);
    setStatusMessage(null);
    setSavingCode("HOME");
    try {
      const res = await fetch("/api/v1/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ homeCurrency: nextHome }),
      });
      if (!res.ok) {
        if (res.status === 409) {
          const data = (await res.json().catch(() => null)) as {
            code?: string;
          } | null;
          if (data?.code === "HOME_CURRENCY_LOCKED") {
            setError(t("homeCurrencyLockedReason"));
            setPendingHomeCurrency(null);
            return;
          }
        }
        setError(tCommon("errorGeneric"));
        return;
      }
      const data = (await res.json()) as {
        settings: { activeCurrencies: string[]; homeCurrency: string };
        clearedCustomRateAccounts?: string[];
      };
      setHomeCurrency(data.settings.homeCurrency);
      setActiveCurrencies(data.settings.activeCurrencies);
      const cleared = data.clearedCustomRateAccounts ?? [];
      setStatusMessage(
        cleared.length > 0
          ? t("homeChangedClearedNotice", {
              currency: data.settings.homeCurrency,
              accounts: cleared.join(", "),
            })
          : t("homeChangedNoneClearedNotice", {
              currency: data.settings.homeCurrency,
            }),
      );
      setPendingHomeCurrency(null);
      notifyDataChanged();
      router.refresh();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSavingCode(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link
          href="/more"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
          <span>{t("backToMore")}</span>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>

      {/* Home currency selector (only active currencies) */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("homeCurrencyLabel")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <select
            id={`${idPrefix}-home-currency`}
            aria-label={t("homeCurrencyLabel")}
            aria-describedby={
              homeCurrencyLocked ? `${idPrefix}-home-locked` : undefined
            }
            value={homeCurrency}
            disabled={savingCode !== null || homeCurrencyLocked}
            onChange={(e) => {
              const next = e.target.value;
              if (next !== homeCurrency) {
                setPendingHomeCurrency(next);
              }
            }}
            className="flex min-h-11 w-full max-w-xs rounded-lg border border-input bg-background px-3 py-2 font-mono text-base uppercase text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            {activeCurrencies.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>

          {homeCurrencyLocked ? (
            <p
              id={`${idPrefix}-home-locked`}
              className="text-xs text-muted-foreground"
            >
              {t("homeCurrencyLockedReason")}
            </p>
          ) : null}

          {statusMessage ? (
            <p role="status" className="text-sm text-foreground">
              {statusMessage}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {fromFallback ? (
        <p className="text-xs text-muted-foreground">{t("fallbackNotice")}</p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {/* Search + switch list */}
      <Card>
        <CardHeader className="space-y-3">
          <search className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-search`}
              className="block text-sm font-medium"
            >
              {t("searchLabel")}
            </label>
            <Input
              id={`${idPrefix}-search`}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              className="min-h-11 text-base"
            />
            {searchQuery.trim().length > 0 ? (
              <p
                role="status"
                aria-live="polite"
                className="text-xs text-muted-foreground"
              >
                {t("searchResultCount", { count: filteredCatalog.length })}
              </p>
            ) : null}
          </search>
        </CardHeader>
        <CardContent className="p-0">
          {filteredCatalog.length === 0 ? (
            <CardDescription className="px-6 py-6 text-center">
              {t("emptySearch")}
            </CardDescription>
          ) : (
            <ul className="divide-y divide-border">
              {filteredCatalog.map((item) => {
                const isActive = activeSet.has(item.code);
                const isHome = item.code === homeCurrency;
                const isInUse = lockedSet.has(item.code);
                const cannotTurnOff = isActive && (isHome || isInUse);
                const switchId = `${idPrefix}-curr-${item.code}`;
                const reasonId = `${idPrefix}-reason-${item.code}`;
                const lockReason = isHome
                  ? t("lockedReasonHome")
                  : isInUse
                    ? t("lockedReasonInUse")
                    : null;

                return (
                  <li
                    key={item.code}
                    className="flex items-center justify-between gap-4 px-6 py-3.5"
                  >
                    <label
                      htmlFor={switchId}
                      className="min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-foreground">
                          {item.code}
                        </span>
                        {item.symbol ? (
                          <span className="text-xs text-muted-foreground">
                            ({item.symbol})
                          </span>
                        ) : null}
                        {isHome ? (
                          <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
                            {t("homeBadge")}
                          </span>
                        ) : null}
                        {isInUse && !isHome ? (
                          <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {t("inUseBadge")}
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {item.name}
                      </p>
                      {cannotTurnOff && lockReason ? (
                        <p
                          id={reasonId}
                          className="text-xs text-muted-foreground"
                        >
                          {lockReason}
                        </p>
                      ) : null}
                    </label>
                    <input
                      id={switchId}
                      type="checkbox"
                      role="switch"
                      checked={isActive}
                      disabled={savingCode !== null || cannotTurnOff}
                      aria-describedby={cannotTurnOff ? reasonId : undefined}
                      onChange={(e) =>
                        void handleToggleCurrency(item.code, e.target.checked)
                      }
                      className="size-5 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* F3: Confirm home currency change warning */}
      <ModalDialog
        open={pendingHomeCurrency !== null}
        onClose={() => setPendingHomeCurrency(null)}
        title={t("homeChangeConfirmTitle", {
          currency: pendingHomeCurrency ?? homeCurrency,
        })}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("homeChangeConfirmBody", { oldCurrency: homeCurrency })}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={savingCode === "HOME"}
              onClick={() => setPendingHomeCurrency(null)}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              disabled={savingCode === "HOME"}
              onClick={() => void confirmHomeCurrencyChange()}
            >
              {savingCode === "HOME"
                ? tCommon("saving")
                : t("homeChangeConfirmAction")}
            </Button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
