"use client";

import { AlertTriangle, Clock, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { DEFAULT_TIMEZONE, getTodayInTimeZone } from "@/domain/dates";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type { QueuedTransactionEntry } from "@/domain/offline-queue";
import type { ApiAccountOption, ApiCategory } from "@/lib/api-types";
import { loadQuickEntryCache } from "@/lib/offline-store";

interface OfflineQueueModalProps {
  open: boolean;
  userId: string;
  isOnline: boolean;
  entries: QueuedTransactionEntry[];
  pendingCount: number;
  replaying: boolean;
  onClose: () => void;
  onSaveEdited: (updated: QueuedTransactionEntry) => Promise<void>;
  onDiscard: (id: string) => Promise<void>;
  onRetryAll: () => Promise<void>;
}

export function OfflineQueueModal({
  open,
  userId,
  isOnline,
  entries,
  pendingCount,
  replaying,
  onClose,
  onSaveEdited,
  onDiscard,
  onRetryAll,
}: OfflineQueueModalProps) {
  const tOffline = useTranslations("offline");
  const tCommon = useTranslations("common");
  const [editingEntry, setEditingEntry] =
    useState<QueuedTransactionEntry | null>(null);

  return (
    <ModalDialog
      open={open}
      onClose={() => {
        setEditingEntry(null);
        onClose();
      }}
      title={tOffline("queueTitle")}
      variant="sheet"
    >
      {editingEntry ? (
        <EditQueuedEntryForm
          userId={userId}
          isOnline={isOnline}
          entry={editingEntry}
          onCancel={() => setEditingEntry(null)}
          onDiscard={async () => {
            await onDiscard(editingEntry.id);
            setEditingEntry(null);
          }}
          onSave={async (updated) => {
            await onSaveEdited(updated);
            setEditingEntry(null);
          }}
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {tOffline("queueDescription")}
          </p>

          {entries.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {tOffline("queueEmpty")}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {entries.map((entry) => {
                const errorText =
                  entry.status === "needs_attention"
                    ? entry.lastError ||
                      tOffline("queueErrorFallback", {
                        status: entry.lastStatus ?? 0,
                      })
                    : null;

                return (
                  <li key={entry.id} className="space-y-2 p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Amount
                            minorUnits={entry.amountMinor}
                            currency={entry.currency}
                          />
                          <span className="text-xs font-normal text-muted-foreground">
                            · {entry.occurredOn}
                          </span>
                        </div>
                        {entry.note ? (
                          <p className="text-xs text-muted-foreground">
                            {entry.note}
                          </p>
                        ) : null}
                      </div>

                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium">
                        {entry.status === "needs_attention" ? (
                          <>
                            <AlertTriangle
                              className="size-3 text-destructive"
                              aria-hidden="true"
                            />
                            <span className="text-destructive">
                              {tOffline("queueStatusAttention")}
                            </span>
                          </>
                        ) : (
                          <>
                            <Clock
                              className="size-3 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="text-muted-foreground">
                              {tOffline("queueStatusPending")}
                            </span>
                          </>
                        )}
                      </span>
                    </div>

                    {errorText ? (
                      <p role="alert" className="text-xs text-destructive">
                        {errorText}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {entry.status === "needs_attention" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingEntry(entry)}
                        >
                          {tOffline("queueEdit")}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void onDiscard(entry.id)}
                        className="gap-1 text-destructive hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{tOffline("queueDiscard")}</span>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {pendingCount > 0 && isOnline ? (
              <Button
                type="button"
                size="sm"
                disabled={replaying}
                onClick={() => void onRetryAll()}
                className="gap-1.5"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                <span>{tOffline("queueRetryAll")}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
            >
              {tCommon("close")}
            </Button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}

function EditQueuedEntryForm({
  userId,
  isOnline,
  entry,
  onCancel,
  onDiscard,
  onSave,
}: {
  userId: string;
  isOnline: boolean;
  entry: QueuedTransactionEntry;
  onCancel: () => void;
  onDiscard: () => Promise<void>;
  onSave: (updated: QueuedTransactionEntry) => Promise<void>;
}) {
  const tOffline = useTranslations("offline");
  const tQuick = useTranslations("quickEntry");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const [accounts, setAccounts] = useState<ApiAccountOption[]>([]);
  const [categories, setCategories] = useState<ApiCategory[]>([]);
  const [timezone, setTimezone] = useState<string>(DEFAULT_TIMEZONE);

  const [accountId, setAccountId] = useState(entry.accountId);
  const [categoryId, setCategoryId] = useState(entry.categoryId ?? "");
  const [amountStr, setAmountStr] = useState(() =>
    minorUnitsToDecimalString(
      entry.amountMinor,
      getCurrencyFractionDigits(entry.currency),
    ),
  );
  const [dateStr, setDateStr] = useState(entry.occurredOn);
  const [note, setNote] = useState(entry.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // O3: Load active accounts and categories so user can switch away from a deleted/archived account or category.
  useEffect(() => {
    let cancelled = false;
    async function loadOptions() {
      const cached = await loadQuickEntryCache(userId);
      if (!cancelled && cached) {
        setAccounts(cached.accounts);
        setCategories(cached.categories);
        setTimezone(cached.timezone || DEFAULT_TIMEZONE);
      }
      if (!isOnline) return;
      try {
        const [accRes, catRes] = await Promise.all([
          fetch("/api/v1/accounts?view=options"),
          fetch("/api/v1/categories"),
        ]);
        if (cancelled) return;
        if (accRes.ok) {
          const data = (await accRes.json()) as {
            accounts: ApiAccountOption[];
          };
          if (!cancelled) setAccounts(data.accounts);
        }
        if (catRes.ok) {
          const data = (await catRes.json()) as { categories: ApiCategory[] };
          if (!cancelled) setCategories(data.categories);
        }
      } catch {
        // Keep cached options
      }
    }
    void loadOptions();
    return () => {
      cancelled = true;
    };
  }, [userId, isOnline]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === accountId) ?? null,
    [accounts, accountId],
  );
  const effectiveCurrency = selectedAccount?.currency ?? entry.currency;
  const maxDate = useMemo(() => getTodayInTimeZone(timezone), [timezone]);

  const filteredCategories = useMemo(() => {
    if (entry.type === "income") {
      return categories.filter((c) => c.kind === "income");
    }
    return categories.filter((c) => c.kind === "expense" && !c.isSystem);
  }, [categories, entry.type]);

  // O3: Label income as income and expense as expense.
  const typeLabel =
    entry.type === "income" ? tQuick("income") : tQuick("expense");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const parsedMinor = parseDecimalToMinorUnits(amountStr, effectiveCurrency);
    if (!parsedMinor || parsedMinor <= 0) {
      setError(tQuick("validationAmount"));
      return;
    }
    setSaving(true);
    try {
      await onSave({
        ...entry,
        accountId: selectedAccount ? selectedAccount.id : accountId,
        currency: effectiveCurrency,
        categoryId: categoryId || null,
        amountMinor: parsedMinor,
        occurredOn: dateStr,
        note: note.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-amount`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {typeLabel} ({effectiveCurrency})
        </label>
        <AmountInput
          id={`${idPrefix}-amount`}
          currency={effectiveCurrency}
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
        />
      </div>

      {accounts.length > 0 ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-account`}
            className="block text-xs font-medium text-muted-foreground"
          >
            {tOffline("queueAccountLabel")}
          </label>
          <select
            id={`${idPrefix}-account`}
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="flex min-h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {!accounts.some((a) => a.id === accountId) ? (
              <option value={accountId}>{accountId}</option>
            ) : null}
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({acc.currency})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {filteredCategories.length > 0 ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-category`}
            className="block text-xs font-medium text-muted-foreground"
          >
            {tOffline("queueCategoryLabel")}
          </label>
          <select
            id={`${idPrefix}-category`}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="flex min-h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">{tOffline("queueNoCategory")}</option>
            {filteredCategories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-date`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {tQuick("dateLabel")}
        </label>
        <Input
          id={`${idPrefix}-date`}
          type="date"
          max={maxDate}
          value={dateStr}
          onChange={(e) => setDateStr(e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-note`}
          className="block text-xs font-medium text-muted-foreground"
        >
          {tQuick("noteLabel")}
        </label>
        <Input
          id={`${idPrefix}-note`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tQuick("notePlaceholder")}
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => void onDiscard()}
          className="gap-1 text-destructive hover:text-destructive"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          <span>{tOffline("queueDiscard")}</span>
        </Button>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={saving}>
            {tOffline("queueSaveRetry")}
          </Button>
        </div>
      </div>
    </form>
  );
}
