"use client";

import { ArrowRight, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { useHideAmounts } from "@/components/hide-amounts-provider";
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
import { usePairedAmounts } from "@/components/use-paired-amounts";
import type { TransactionType } from "@/domain/accounts";
import {
  formatMoney,
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type {
  ApiAccountOption,
  ApiCategory,
  ApiRate,
  ApiTransaction,
} from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";

interface ActivityListProps {
  initialTransactions: ApiTransaction[];
  initialNextCursor: string | null;
  accounts: ApiAccountOption[];
  categories: ApiCategory[];
  rates: ApiRate[];
  homeCurrency: string;
  todayIso: string;
  initialCategoryId?: string;
  initialUntracked?: boolean;
  initialFrom?: string;
  initialTo?: string;
}

function formatDayHeading(dayKey: string, locale: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function ActivityList({
  initialTransactions,
  initialNextCursor,
  accounts,
  categories,
  rates,
  homeCurrency,
  todayIso,
  initialCategoryId = "",
  initialUntracked = false,
  initialFrom = "",
  initialTo = "",
}: ActivityListProps) {
  const router = useRouter();
  const locale = useLocale();
  const { hideAmounts } = useHideAmounts();
  const t = useTranslations("activity");
  const tCategories = useTranslations("categories");
  const tCommon = useTranslations("common");
  const tAmount = useTranslations("amount");
  const idPrefix = useId();

  const [transactions, setTransactions] =
    useState<ApiTransaction[]>(initialTransactions);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialNextCursor,
  );
  const [accountFilter, setAccountFilter] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [categoryFilter, setCategoryFilter] =
    useState<string>(initialCategoryId);
  const [untrackedFilter, setUntrackedFilter] =
    useState<boolean>(initialUntracked);
  const [fromFilter, setFromFilter] = useState<string>(initialFrom);
  const [toFilter, setToFilter] = useState<string>(initialTo);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const [editing, setEditing] = useState<ApiTransaction | null>(null);

  const fetchList = useCallback(
    async (opts: {
      account: string;
      type: string;
      categoryId?: string;
      untracked?: boolean;
      from?: string;
      to?: string;
      cursor?: string | null;
      append?: boolean;
    }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const append = opts.append ?? false;
      setListError(null);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }

      try {
        const params = new URLSearchParams();
        if (opts.account) params.set("accountId", opts.account);
        if (opts.type) params.set("type", opts.type);
        if (opts.untracked) {
          params.set("untracked", "1");
        } else if (opts.categoryId) {
          params.set("categoryId", opts.categoryId);
        }
        if (opts.from) params.set("from", opts.from);
        if (opts.to) params.set("to", opts.to);
        if (opts.cursor) params.set("cursor", opts.cursor);
        const qs = params.toString();

        const res = await fetch(`/api/v1/transactions${qs ? `?${qs}` : ""}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setListError(t("loadError"));
          return;
        }
        const data = (await res.json()) as {
          transactions: ApiTransaction[];
          nextCursor: string | null;
        };
        if (controller.signal.aborted) return;

        setTransactions((prev) =>
          append ? [...prev, ...data.transactions] : data.transactions,
        );
        setNextCursor(data.nextCursor);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!controller.signal.aborted) {
          setListError(t("loadError"));
        }
      } finally {
        if (abortControllerRef.current === controller) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    const handler = () => {
      void fetchList({
        account: accountFilter,
        type: typeFilter,
        categoryId: categoryFilter,
        untracked: untrackedFilter,
        from: fromFilter,
        to: toFilter,
        cursor: null,
        append: false,
      });
    };
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handler);
    };
  }, [
    fetchList,
    accountFilter,
    typeFilter,
    categoryFilter,
    untrackedFilter,
    fromFilter,
    toFilter,
  ]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleFilterChange = (nextAccount: string, nextType: string) => {
    setAccountFilter(nextAccount);
    setTypeFilter(nextType);
    void fetchList({
      account: nextAccount,
      type: nextType,
      categoryId: categoryFilter,
      untracked: untrackedFilter,
      from: fromFilter,
      to: toFilter,
      cursor: null,
      append: false,
    });
  };

  const handleClearExtraFilters = () => {
    setCategoryFilter("");
    setUntrackedFilter(false);
    setFromFilter("");
    setToFilter("");
    router.replace("/activity");
    void fetchList({
      account: accountFilter,
      type: typeFilter,
      categoryId: "",
      untracked: false,
      from: "",
      to: "",
      cursor: null,
      append: false,
    });
  };

  const activeCategoryName = useMemo(() => {
    if (!categoryFilter) return null;
    const cat = categories.find((c) => c.id === categoryFilter);
    if (!cat) return null;
    return cat.isSystem ? tCategories("untrackedLabel") : cat.name;
  }, [categoryFilter, categories, tCategories]);

  const groupedByDay = useMemo(() => {
    const groups: { dayKey: string; items: ApiTransaction[] }[] = [];
    for (const tx of transactions) {
      const dayKey = tx.occurredOn;
      const last = groups[groups.length - 1];
      if (last && last.dayKey === dayKey) {
        last.items.push(tx);
      } else {
        groups.push({ dayKey, items: [tx] });
      }
    }
    return groups;
  }, [transactions]);

  const txTypeLabel = (txType: TransactionType) => {
    switch (txType) {
      case "expense":
        return t("typeExpense");
      case "income":
        return t("typeIncome");
      case "transfer":
        return t("typeTransfer");
      case "adjustment":
        return t("typeAdjustment");
    }
  };

  const getPrimaryLabel = (tx: ApiTransaction) => {
    if (tx.type === "transfer") {
      return t("transferRoute", {
        from: tx.accountName,
        to: tx.destinationAccountName ?? "",
      });
    }
    if (tx.categoryIsSystem) {
      return tCategories("untrackedLabel");
    }
    return tx.categoryName ?? t("uncategorized");
  };

  return (
    <div className="space-y-6">
      <search aria-label={t("filtersLabel")} className="space-y-3">
        {categoryFilter || untrackedFilter || fromFilter || toFilter ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-foreground">
              {untrackedFilter ? (
                <span className="font-medium">
                  {t("activeFilterUntracked")}
                </span>
              ) : activeCategoryName ? (
                <span className="font-medium">
                  {t("activeFilterCategory", { name: activeCategoryName })}
                </span>
              ) : null}
              {fromFilter && toFilter ? (
                <span className="text-muted-foreground">
                  {t("activeFilterDates", { from: fromFilter, to: toFilter })}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClearExtraFilters}
              className="h-7 px-2 text-xs"
            >
              {t("clearFilters")}
            </Button>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-account`}
              className="block text-xs font-medium text-muted-foreground"
            >
              {t("filterAccount")}
            </label>
            <select
              id={`${idPrefix}-account`}
              value={accountFilter}
              onChange={(e) => handleFilterChange(e.target.value, typeFilter)}
              className="flex min-h-11 w-full rounded-lg border border-input bg-card px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{t("filterAllAccounts")}</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-type`}
              className="block text-xs font-medium text-muted-foreground"
            >
              {t("filterType")}
            </label>
            <select
              id={`${idPrefix}-type`}
              value={typeFilter}
              onChange={(e) =>
                handleFilterChange(accountFilter, e.target.value)
              }
              className="flex min-h-11 w-full rounded-lg border border-input bg-card px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{t("filterAllTypes")}</option>
              <option value="expense">{t("typeExpense")}</option>
              <option value="income">{t("typeIncome")}</option>
              <option value="transfer">{t("typeTransfer")}</option>
              <option value="adjustment">{t("typeAdjustment")}</option>
            </select>
          </div>
        </div>
      </search>

      {listError ? (
        <p role="alert" className="text-sm text-destructive">
          {listError}
        </p>
      ) : null}

      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {tCommon("loading")}
        </p>
      ) : groupedByDay.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("emptyTitle")}</CardTitle>
            <CardDescription>{t("emptyDescription")}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="space-y-6">
          {groupedByDay.map(({ dayKey, items }) => (
            <section key={dayKey} className="space-y-2.5">
              <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {formatDayHeading(dayKey, locale)}
              </h2>
              <Card>
                <CardContent className="p-0">
                  <ul className="divide-y divide-border">
                    {items.map((tx) => {
                      const label = getPrimaryLabel(tx);
                      const amountAccessible = hideAmounts
                        ? tAmount("hiddenLabel")
                        : formatMoney(tx.amountMinor, tx.currency, locale);
                      return (
                        <li key={tx.id}>
                          <button
                            type="button"
                            onClick={() => setEditing(tx)}
                            aria-label={t("editTransactionFor", {
                              label,
                              account: tx.accountName,
                              amount: amountAccessible,
                            })}
                            className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-start transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <p className="truncate text-sm font-medium text-foreground">
                                {label}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {tx.type === "transfer"
                                  ? tx.exchangeRate &&
                                    tx.destinationCurrency &&
                                    tx.destinationCurrency !== tx.currency
                                    ? t("rateUsed", { rate: tx.exchangeRate })
                                    : txTypeLabel(tx.type)
                                  : `${tx.accountName} · ${txTypeLabel(tx.type)}`}
                                {tx.note ? ` · ${tx.note}` : ""}
                              </p>
                            </div>

                            <div className="shrink-0 text-end">
                              <div className="text-sm font-semibold">
                                {tx.type === "expense" ? (
                                  <span className="me-0.5">-</span>
                                ) : tx.type === "income" ? (
                                  <span className="me-0.5">+</span>
                                ) : null}
                                <Amount
                                  minorUnits={tx.amountMinor}
                                  currency={tx.currency}
                                />
                              </div>
                              {tx.type === "transfer" &&
                              tx.destinationAmountMinor !== null &&
                              tx.destinationCurrency &&
                              tx.destinationCurrency !== tx.currency ? (
                                <div className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                  <ArrowRight
                                    className="size-3 rtl:rotate-180"
                                    aria-hidden="true"
                                  />
                                  <Amount
                                    minorUnits={tx.destinationAmountMinor}
                                    currency={tx.destinationCurrency}
                                  />
                                </div>
                              ) : null}
                              {tx.type !== "transfer" &&
                              tx.originalAmountMinor !== null &&
                              tx.originalCurrency &&
                              tx.originalCurrency !== tx.currency ? (
                                <div className="text-xs text-muted-foreground">
                                  <Amount
                                    minorUnits={tx.originalAmountMinor}
                                    currency={tx.originalCurrency}
                                  />
                                </div>
                              ) : null}
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            </section>
          ))}

          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                disabled={loadingMore}
                onClick={() =>
                  void fetchList({
                    account: accountFilter,
                    type: typeFilter,
                    categoryId: categoryFilter,
                    untracked: untrackedFilter,
                    from: fromFilter,
                    to: toFilter,
                    cursor: nextCursor,
                    append: true,
                  })
                }
              >
                {loadingMore ? tCommon("loading") : tCommon("loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ModalDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={t("editTitle")}
      >
        {editing ? (
          <EditTransactionForm
            key={editing.id}
            editing={editing}
            accounts={accounts}
            categories={categories}
            rates={rates}
            homeCurrency={homeCurrency}
            todayIso={todayIso}
            onClose={() => setEditing(null)}
          />
        ) : null}
      </ModalDialog>
    </div>
  );
}

function EditTransactionForm({
  editing,
  accounts,
  categories,
  rates,
  homeCurrency,
  todayIso,
  onClose,
}: {
  editing: ApiTransaction;
  accounts: ApiAccountOption[];
  categories: ApiCategory[];
  rates: ApiRate[];
  homeCurrency: string;
  todayIso: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useTranslations("activity");
  const tCategories = useTranslations("categories");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const [editAccountId, setEditAccountId] = useState(editing.accountId);
  const [editDestAccountId, setEditDestAccountId] = useState(
    editing.destinationAccountId ?? "",
  );
  const [editCategoryId, setEditCategoryId] = useState(editing.categoryId ?? "");
  const [editDateStr, setEditDateStr] = useState(editing.occurredOn);
  const [editNote, setEditNote] = useState(editing.note ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // For signed adjustment transactions, keep a direct amount input.
  const [adjustmentAmountInput, setAdjustmentAmountInput] = useState(() =>
    minorUnitsToDecimalString(
      editing.amountMinor,
      getCurrencyFractionDigits(editing.currency),
    ),
  );

  const editAccount = useMemo(
    () => accounts.find((a) => a.id === editAccountId) ?? null,
    [accounts, editAccountId],
  );
  const editDestAccount = useMemo(
    () => accounts.find((a) => a.id === editDestAccountId) ?? null,
    [accounts, editDestAccountId],
  );

  // F10: Preserve the original-currency reference (or initial transaction currency)
  // so changing account resets account-currency amount and recomputes cleanly.
  const baseCurrency =
    editing.type === "transfer"
      ? (editAccount?.currency ?? editing.currency)
      : (editing.originalCurrency ?? editing.currency);

  const counterCurrency =
    editing.type === "transfer"
      ? (editDestAccount?.currency ?? editing.destinationCurrency ?? baseCurrency)
      : (editAccount?.currency ?? editing.currency);

  const initialBaseMinor =
    editing.type === "transfer"
      ? editing.amountMinor
      : (editing.originalAmountMinor ?? Math.abs(editing.amountMinor));

  const initialCounterMinor =
    editing.type === "transfer"
      ? editing.destinationAmountMinor
      : Math.abs(editing.amountMinor);

  const paired = usePairedAmounts({
    baseCurrency,
    counterCurrency,
    homeCurrency,
    baseAccount: editing.type === "transfer" ? editAccount : null,
    counterAccount: editing.type === "transfer" ? editDestAccount : editAccount,
    initialRates: rates,
    initialBaseMinor,
    initialCounterMinor,
    enabled: editing.type !== "adjustment",
  });

  const editCategories = useMemo(() => {
    if (editing.type === "transfer") return [];
    if (editing.type === "income") {
      return categories.filter((c) => c.kind === "income");
    }
    return categories.filter((c) => c.kind === "expense");
  }, [categories, editing.type]);

  const handleSourceAccountChange = (nextAccId: string) => {
    setEditAccountId(nextAccId);
    const nextAcc = accounts.find((a) => a.id === nextAccId) ?? null;
    if (editing.type === "transfer") {
      if (nextAccId === editDestAccountId) {
        const nextDest = accounts.find((a) => a.id !== nextAccId) ?? null;
        setEditDestAccountId(nextDest?.id ?? "");
        paired.resetForCounterAccount(nextDest, nextAcc);
      } else {
        paired.resetForCounterAccount(editDestAccount, nextAcc);
      }
    } else if (editing.type !== "adjustment") {
      // F10: Switching account resets account-currency amount and recomputes from baseCurrency.
      paired.resetForCounterAccount(nextAcc);
    }
  };

  const handleDestAccountChange = (nextDestId: string) => {
    setEditDestAccountId(nextDestId);
    const nextDest = accounts.find((a) => a.id === nextDestId) ?? null;
    paired.resetForCounterAccount(nextDest);
  };

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editAccount) return;
    setEditError(null);

    let amountMinor: number | null;
    let destinationAmountMinor: number | null = null;
    let originalAmountMinor: number | null | undefined;
    let originalCurrency: string | null | undefined;

    if (editing.type === "adjustment") {
      amountMinor = parseDecimalToMinorUnits(
        adjustmentAmountInput,
        editAccount.currency,
      );
      if (amountMinor === null || amountMinor === 0) {
        setEditError(tCommon("errorGeneric"));
        return;
      }
    } else if (editing.type === "transfer") {
      amountMinor = paired.parsedBaseMinor;
      if (!amountMinor || amountMinor <= 0) {
        setEditError(tCommon("errorGeneric"));
        return;
      }
      if (paired.isCrossCurrency && editDestAccount) {
        if (!paired.parsedCounterMinor || paired.parsedCounterMinor <= 0) {
          setEditError(tCommon("errorGeneric"));
          return;
        }
        destinationAmountMinor = paired.parsedCounterMinor;
      }
    } else {
      // Expense / Income
      amountMinor = paired.isCrossCurrency
        ? paired.parsedCounterMinor
        : paired.parsedBaseMinor;
      if (!amountMinor || amountMinor <= 0) {
        setEditError(tCommon("errorGeneric"));
        return;
      }
      if (paired.isCrossCurrency) {
        if (!paired.parsedBaseMinor || paired.parsedBaseMinor <= 0) {
          setEditError(tCommon("errorGeneric"));
          return;
        }
        originalAmountMinor = paired.parsedBaseMinor;
        originalCurrency = baseCurrency;
      } else {
        originalAmountMinor = null;
        originalCurrency = null;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        accountId: editAccount.id,
        amountMinor,
        categoryId:
          editing.type === "transfer" ? null : editCategoryId || null,
        occurredOn: editDateStr,
        note: editNote.trim() || null,
        destinationAccountId:
          editing.type === "transfer" ? editDestAccountId || null : null,
        destinationAmountMinor,
      };
      if (originalAmountMinor !== undefined && originalCurrency !== undefined) {
        payload.originalAmountMinor = originalAmountMinor;
        payload.originalCurrency = originalCurrency;
      }

      const res = await fetch(`/api/v1/transactions/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "SALARY_TRANSACTION_DATE_LOCKED") {
          setEditError(t("errorEditSalaryTxDate"));
          return;
        }
        if (data?.code === "SALARY_TRANSACTION_TYPE_LOCKED") {
          setEditError(t("errorEditSalaryTxType"));
          return;
        }
        if (data?.code === "ARCHIVED_CREDIT_OWES_MONEY") {
          setEditError(t("errorArchivedCreditOwes"));
          return;
        }
        if (data?.code === "ACCOUNT_ARCHIVED") {
          setEditError(t("errorAccountArchived"));
          return;
        }
        setEditError(tCommon("errorGeneric"));
        return;
      }

      onClose();
      notifyDataChanged();
      router.refresh();
    } catch {
      setEditError(tCommon("errorGeneric"));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteEdit() {
    setDeleting(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/v1/transactions/${editing.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (data?.code === "SALARY_TRANSACTION_LOCKED") {
          setEditError(t("errorDeleteSalaryTx"));
          return;
        }
        if (data?.code === "SALARY_TRANSACTION_DATE_LOCKED") {
          setEditError(t("errorEditSalaryTxDate"));
          return;
        }
        if (data?.code === "SALARY_TRANSACTION_TYPE_LOCKED") {
          setEditError(t("errorEditSalaryTxType"));
          return;
        }
        if (data?.code === "ARCHIVED_CREDIT_OWES_MONEY") {
          setEditError(t("errorArchivedCreditOwes"));
          return;
        }
        setEditError(tCommon("errorGeneric"));
        return;
      }
      onClose();
      notifyDataChanged();
      router.refresh();
    } catch {
      setEditError(tCommon("errorGeneric"));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <form onSubmit={handleSaveEdit} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-edit-acc`}
          className="block text-sm font-medium"
        >
          {t("accountLabel")}
        </label>
        <select
          id={`${idPrefix}-edit-acc`}
          value={editAccountId}
          onChange={(e) => handleSourceAccountChange(e.target.value)}
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
        >
          {accounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {acc.name} ({acc.currency})
            </option>
          ))}
        </select>
      </div>

      {editing.type === "transfer" ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-edit-dest`}
            className="block text-sm font-medium"
          >
            {t("toAccountLabel")}
          </label>
          <select
            id={`${idPrefix}-edit-dest`}
            value={editDestAccountId}
            onChange={(e) => handleDestAccountChange(e.target.value)}
            className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
          >
            {accounts
              .filter((a) => a.id !== editAccountId)
              .map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
          </select>
        </div>
      ) : null}

      {editing.type === "adjustment" ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-edit-amt`}
            className="block text-sm font-medium"
          >
            {t("amountLabel", {
              currency: editAccount?.currency ?? editing.currency,
            })}
          </label>
          <AmountInput
            id={`${idPrefix}-edit-amt`}
            currency={editAccount?.currency ?? editing.currency}
            required
            value={adjustmentAmountInput}
            onChange={(e) => setAdjustmentAmountInput(e.target.value)}
            className="min-h-11 text-base"
          />
        </div>
      ) : !paired.isCrossCurrency ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-edit-amt`}
            className="block text-sm font-medium"
          >
            {t("amountLabel", {
              currency: editAccount?.currency ?? editing.currency,
            })}
          </label>
          <AmountInput
            id={`${idPrefix}-edit-amt`}
            currency={editAccount?.currency ?? editing.currency}
            required
            value={paired.baseInput}
            onChange={(e) => paired.setBaseValue(e.target.value)}
            className="min-h-11 text-base"
          />
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-edit-base`}
                className="block text-sm font-medium"
              >
                {editing.type === "transfer"
                  ? t("amountLabel", { currency: baseCurrency })
                  : t("originalAmountLabel", { currency: baseCurrency })}
              </label>
              <AmountInput
                id={`${idPrefix}-edit-base`}
                currency={baseCurrency}
                required
                value={paired.baseInput}
                onChange={(e) => paired.setBaseValue(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-edit-counter`}
                className="block text-sm font-medium"
              >
                {editing.type === "transfer"
                  ? t("receivedAmountLabel", { currency: counterCurrency })
                  : t("amountLabel", { currency: counterCurrency })}
              </label>
              <AmountInput
                id={`${idPrefix}-edit-counter`}
                currency={counterCurrency}
                required
                value={paired.counterInput}
                onChange={(e) => paired.setCounterValue(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>
          </div>

          {paired.impliedRate ? (
            <p className="text-xs text-muted-foreground">
              {t("rateUsed", { rate: paired.impliedRate })}
            </p>
          ) : null}
        </div>
      )}

      {editing.type !== "transfer" ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-edit-cat`}
            className="block text-sm font-medium"
          >
            {t("categoryLabel")}
          </label>
          <select
            id={`${idPrefix}-edit-cat`}
            value={editCategoryId}
            onChange={(e) => setEditCategoryId(e.target.value)}
            className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
          >
            <option value="">{t("uncategorized")}</option>
            {editCategories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.isSystem ? tCategories("untrackedLabel") : cat.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-edit-date`}
          className="block text-sm font-medium"
        >
          {t("dateLabel")}
        </label>
        <Input
          id={`${idPrefix}-edit-date`}
          type="date"
          max={todayIso}
          value={editDateStr}
          onChange={(e) => setEditDateStr(e.target.value)}
          className="min-h-11 text-base"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-edit-note`}
          className="block text-sm font-medium"
        >
          {t("noteLabel")}
        </label>
        <Input
          id={`${idPrefix}-edit-note`}
          type="text"
          maxLength={500}
          value={editNote}
          onChange={(e) => setEditNote(e.target.value)}
          placeholder={t("notePlaceholder")}
          className="min-h-11 text-base"
        />
      </div>

      {editError ? (
        <p role="alert" className="text-sm text-destructive">
          {editError}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-2">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={deleting || saving}
          onClick={handleDeleteEdit}
          className="gap-1.5"
        >
          <Trash2 className="size-4" aria-hidden="true" />
          <span>{deleting ? tCommon("deleting") : tCommon("delete")}</span>
        </Button>

        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={saving || deleting}>
            {saving ? tCommon("saving") : tCommon("save")}
          </Button>
        </div>
      </div>
    </form>
  );
}
