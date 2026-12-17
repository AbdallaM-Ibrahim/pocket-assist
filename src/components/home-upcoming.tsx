"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Amount } from "@/components/amount";
import { PaydayPlanSheet } from "@/components/payday-plan-sheet";
import {
  RecurringConfirmSheet,
  RecurringSkipDialog,
} from "@/components/recurring-confirm-sheet";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type {
  ApiAccountOption,
  ApiPaydayPlan,
  ApiRate,
  ApiUpcomingItem,
} from "@/lib/api-types";
import { DATA_CHANGED_EVENT } from "@/lib/events";

interface HomeUpcomingProps {
  initialItems: ApiUpcomingItem[];
  accounts: ApiAccountOption[];
  rates: ApiRate[];
  homeCurrency: string;
  todayIso: string;
  offlineDisabled?: boolean;
  confirmTrigger?: { id: string; seq: number } | null;
}

export function HomeUpcoming({
  initialItems,
  accounts,
  rates,
  homeCurrency,
  todayIso,
  offlineDisabled = false,
  confirmTrigger = null,
}: HomeUpcomingProps) {
  const tHome = useTranslations("home");
  const tPlan = useTranslations("plan");
  const offlineNoteId = useId();

  const [allItems, setAllItems] = useState<ApiUpcomingItem[]>(initialItems);
  const items = allItems.slice(0, 3);
  const [confirming, setConfirming] = useState<ApiUpcomingItem | null>(null);
  const [skippingItem, setSkippingItem] = useState<ApiUpcomingItem | null>(
    null,
  );
  const [paydayPlan, setPaydayPlan] = useState<ApiPaydayPlan | null>(null);
  const [dismissedTriggerSeq, setDismissedTriggerSeq] = useState<number>(0);
  const abortRef = useRef<AbortController | null>(null);

  // E1: Derive externally triggered salary confirm item without setState in an effect.
  const triggeredConfirming =
    confirmTrigger && confirmTrigger.seq !== dismissedTriggerSeq
      ? (allItems.find((i) => i.recurringItemId === confirmTrigger.id) ?? null)
      : null;
  const activeConfirming = confirming ?? triggeredConfirming;

  // F17: AbortController cancellation so an older response cannot restore a just-paid row.
  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/v1/upcoming?days=30", {
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) return;
      const data = (await res.json()) as { items: ApiUpcomingItem[] };
      if (controller.signal.aborted) return;
      setAllItems(data.items);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }, []);

  useEffect(() => {
    const handler = () => {
      void reload();
    };
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handler);
      abortRef.current?.abort();
    };
  }, [reload]);

  const reminderKindLabel = (kind: ApiUpcomingItem["kind"]) => {
    switch (kind) {
      case "credit_statement":
        return tPlan("reminderStatement");
      case "credit_purchase":
        return tPlan("reminderPurchase");
      case "certificate_expiry":
        return tPlan("reminderCertificate");
      default:
        return null;
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-base">{tHome("upcomingTitle")}</CardTitle>
            <CardDescription>
            {tPlan("comingUpDescription")}
            {offlineDisabled ? (
              <span id={offlineNoteId} className="mt-1 block text-xs">
                {tHome("offlineActionDisabled")}
              </span>
            ) : null}
          </CardDescription>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link href="/plan">{tHome("viewAllPlan")}</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {items.length === 0 ? (
            <p className="px-6 pb-5 text-sm text-muted-foreground">
              {tHome("noUpcoming")}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((item) => {
                const isRecurring = item.recurringItemId !== null;
                const reminderLabel = reminderKindLabel(item.kind);
                return (
                  <li
                    key={item.id}
                    className="flex flex-col gap-2.5 px-6 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-sm font-medium text-foreground">
                            {item.title}
                          </p>
                          {item.overdue ? (
                            <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
                              {tPlan("overdueBadge")}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {reminderLabel
                            ? `${reminderLabel} · ${item.date}`
                            : item.date}
                        </p>
                      </div>

                      {item.amountMinor !== null && item.currency ? (
                        <div className="shrink-0 text-end">
                          <div className="text-sm font-semibold">
                            {item.isVariable
                              ? tPlan("variableEstimatePrefix")
                              : ""}
                            <Amount
                              minorUnits={item.amountMinor}
                              currency={item.currency}
                            />
                          </div>
                          {item.currency !== homeCurrency &&
                          item.homeAmountMinor !== null ? (
                            <div className="text-xs text-muted-foreground">
                              <Amount
                                minorUnits={item.homeAmountMinor}
                                currency={homeCurrency}
                              />
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {isRecurring ? (
                      <div className="flex shrink-0 items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={offlineDisabled}
                          aria-describedby={
                            offlineDisabled ? offlineNoteId : undefined
                          }
                          aria-label={
                            item.kind === "income"
                              ? tPlan("receivedActionFor", {
                                  title: item.title,
                                  date: item.date,
                                })
                              : tPlan("paidActionFor", {
                                  title: item.title,
                                  date: item.date,
                                })
                          }
                          onClick={() => setConfirming(item)}
                        >
                          {item.kind === "income"
                            ? tPlan("receivedButton")
                            : tPlan("paidButton")}
                        </Button>
                        {!item.startsPeriod ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={offlineDisabled}
                            aria-describedby={
                              offlineDisabled ? offlineNoteId : undefined
                            }
                            aria-label={tPlan("skipActionFor", {
                              title: item.title,
                              date: item.date,
                            })}
                            onClick={() => setSkippingItem(item)}
                            className="text-xs text-muted-foreground"
                          >
                            {tPlan("skipThisTimeButton")}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <RecurringConfirmSheet
        item={activeConfirming}
        accounts={accounts}
        rates={rates}
        homeCurrency={homeCurrency}
        todayIso={todayIso}
        onClose={() => {
          setConfirming(null);
          if (confirmTrigger) {
            setDismissedTriggerSeq(confirmTrigger.seq);
          }
        }}
        onPaydayPlan={(plan) => setPaydayPlan(plan)}
      />

      <RecurringSkipDialog
        item={skippingItem}
        onClose={() => setSkippingItem(null)}
      />

      <PaydayPlanSheet
        plan={paydayPlan}
        homeCurrency={homeCurrency}
        onClose={() => setPaydayPlan(null)}
      />
    </>
  );
}
