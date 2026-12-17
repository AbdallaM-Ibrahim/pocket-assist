"use client";

import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState, type FormEvent } from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  getCurrencyFractionDigits,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import {
  computeCatchUpAdjustments,
  computeCatchUpSpendingGap,
  validateCatchUpNamedSpends,
} from "@/domain/plan";
import type { ApiAccount, ApiCategory } from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface CatchUpFlowProps {
  accounts: ApiAccount[];
  categories: ApiCategory[];
  todayIso: string;
}

interface NamedSpendDraft {
  key: string;
  accountId: string;
  amountInput: string;
  categoryId: string;
  note: string;
}

export function CatchUpFlow({
  accounts,
  categories,
  todayIso,
}: CatchUpFlowProps) {
  const router = useRouter();
  const t = useTranslations("catchUp");
  const tCommon = useTranslations("common");
  const idPrefix = useId();

  const [catchUpId] = useState(() => crypto.randomUUID());
  const [enteredByAccount, setEnteredByAccount] = useState<
    Record<string, string>
  >(() => {
    const initial: Record<string, string> = {};
    for (const acc of accounts) {
      initial[acc.id] = minorUnitsToDecimalString(
        acc.balanceMinor,
        getCurrencyFractionDigits(acc.currency),
      );
    }
    return initial;
  });

  // I5: Track only accounts the user explicitly confirmed or changed.
  const [confirmedIds, setConfirmedIds] = useState<Set<string>>(() => new Set());
  const [namedSpends, setNamedSpends] = useState<NamedSpendDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const expenseCategories = useMemo(
    () => categories.filter((c) => c.kind === "expense" && !c.isSystem),
    [categories],
  );

  // Per-account named spend total (in account currency minor units) and raw difference.
  const namedTotalByAccount = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of namedSpends) {
      const acc = accounts.find((a) => a.id === s.accountId);
      if (!acc) continue;
      const minor = parseDecimalToMinorUnits(s.amountInput, acc.currency);
      if (!minor || minor <= 0) continue;
      map.set(s.accountId, (map.get(s.accountId) ?? 0) + minor);
    }
    return map;
  }, [accounts, namedSpends]);

  const rawDiffByAccount = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of accounts) {
      const parsed = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      map.set(acc.id, parsed !== null ? parsed - acc.balanceMinor : 0);
    }
    return map;
  }, [accounts, enteredByAccount]);

  // Per-account spending gap (non-negative BigInt) before named spends.
  const spendingGapByAccount = useMemo(() => {
    const map = new Map<string, bigint>();
    for (const acc of accounts) {
      const parsed = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      const entered = parsed ?? acc.balanceMinor;
      map.set(
        acc.id,
        computeCatchUpSpendingGap(acc.type, acc.balanceMinor, entered),
      );
    }
    return map;
  }, [accounts, enteredByAccount]);

  // Live per-account validation and gap preview using the exact same domain rules as the server.
  const { liveGapByAccount, liveNamedSpendErrorByAccount } = useMemo(() => {
    const gapMap = new Map<string, number>();
    const errMap = new Map<string, string>();

    const parsedSpends = namedSpends
      .map((s) => {
        const acc = accounts.find((a) => a.id === s.accountId);
        if (!acc) return null;
        const minor = parseDecimalToMinorUnits(s.amountInput, acc.currency);
        if (!minor || minor <= 0) return null;
        return {
          accountId: s.accountId,
          amountMinor: minor,
          categoryId: s.categoryId || null,
          note: s.note || null,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    for (const acc of accounts) {
      const parsed = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      const accInput = {
        accountId: acc.id,
        type: acc.type,
        calculatedBalanceMinor: acc.balanceMinor,
        enteredBalanceMinor: parsed ?? acc.balanceMinor,
      };
      const spendsForAcc = parsedSpends.filter((s) => s.accountId === acc.id);
      const validation = validateCatchUpNamedSpends([accInput], spendsForAcc);
      if (!validation.ok) {
        errMap.set(acc.id, t("validationSpendExceedsGap"));
        continue;
      }
      const adjustments = computeCatchUpAdjustments([accInput], spendsForAcc);
      gapMap.set(acc.id, adjustments[0]?.adjustmentAmountMinor ?? 0);
    }

    return { liveGapByAccount: gapMap, liveNamedSpendErrorByAccount: errMap };
  }, [accounts, enteredByAccount, namedSpends, t]);

  const hasLiveNamedSpendError = liveNamedSpendErrorByAccount.size > 0;

  function clearFieldError(fieldId: string) {
    setFieldErrors((prev) => {
      if (!(fieldId in prev)) return prev;
      const next = { ...prev };
      delete next[fieldId];
      return next;
    });
  }

  function focusField(fieldId: string) {
    requestAnimationFrame(() => {
      document.getElementById(fieldId)?.focus();
    });
  }

  function addNamedSpend() {
    if (accounts.length === 0) return;
    // Prefer an account that is confirmed and has a spending gap.
    const preferred =
      accounts.find(
        (a) =>
          confirmedIds.has(a.id) &&
          (spendingGapByAccount.get(a.id) ?? BigInt(0)) > BigInt(0),
      ) ??
      accounts.find((a) => confirmedIds.has(a.id)) ??
      accounts[0];

    setNamedSpends((prev) => [
      ...prev,
      {
        key: crypto.randomUUID(),
        accountId: preferred.id,
        amountInput: "",
        categoryId: expenseCategories[0]?.id ?? "",
        note: "",
      },
    ]);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const nextFieldErrors: Record<string, string> = {};
    let firstInvalidId: string | null = null;
    const recordError = (fieldId: string, message: string) => {
      if (!nextFieldErrors[fieldId]) {
        nextFieldErrors[fieldId] = message;
      }
      if (!firstInvalidId) {
        firstInvalidId = fieldId;
      }
    };

    const selectedAccounts = accounts.filter((acc) => confirmedIds.has(acc.id));
    if (selectedAccounts.length === 0) {
      const firstId = accounts[0] ? `${idPrefix}-acc-${accounts[0].id}` : null;
      if (firstId) {
        recordError(firstId, t("validationSelectAccount"));
      }
      setFieldErrors(nextFieldErrors);
      setError(t("validationSelectAccount"));
      if (firstInvalidId) focusField(firstInvalidId);
      return;
    }

    const accountPayload: {
      accountId: string;
      enteredBalanceMinor: number;
      expectedCalculatedBalanceMinor: number;
    }[] = [];

    for (const acc of selectedAccounts) {
      const inputId = `${idPrefix}-acc-${acc.id}`;
      const minor = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      if (minor === null) {
        recordError(inputId, t("validationBalance"));
        continue;
      }
      accountPayload.push({
        accountId: acc.id,
        enteredBalanceMinor: minor,
        expectedCalculatedBalanceMinor: acc.balanceMinor,
      });
    }

    const selectedIdSet = new Set(selectedAccounts.map((a) => a.id));
    const spendPayload: {
      accountId: string;
      amountMinor: number;
      categoryId: string | null;
      note: string | null;
    }[] = [];
    const spendTotalsByAccount = new Map<string, bigint>();

    for (let idx = 0; idx < namedSpends.length; idx++) {
      const s = namedSpends[idx];
      const acc = accounts.find((a) => a.id === s.accountId);
      if (!acc) continue;
      if (!s.amountInput.trim()) continue;
      const amtId = `${idPrefix}-sp-amt-${idx}`;
      const accSelectId = `${idPrefix}-sp-acc-${idx}`;

      if (!selectedIdSet.has(s.accountId)) {
        recordError(accSelectId, t("validationSelectAccount"));
        continue;
      }

      const minor = parseDecimalToMinorUnits(s.amountInput, acc.currency);
      if (!minor || minor <= 0) {
        recordError(amtId, t("validationSpendAmount"));
        continue;
      }

      const nextTotal =
        (spendTotalsByAccount.get(s.accountId) ?? BigInt(0)) + BigInt(minor);
      const maxGap = spendingGapByAccount.get(s.accountId) ?? BigInt(0);
      if (nextTotal > maxGap) {
        recordError(amtId, t("validationSpendExceedsGap"));
        continue;
      }

      spendTotalsByAccount.set(s.accountId, nextTotal);
      spendPayload.push({
        accountId: s.accountId,
        amountMinor: minor,
        categoryId: s.categoryId || null,
        note: s.note.trim() || null,
      });
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      if (firstInvalidId) focusField(firstInvalidId);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/catch-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: catchUpId,
          occurredOn: todayIso,
          accounts: accountPayload,
          namedSpends: spendPayload,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (res.status === 409 && data?.code === "STALE_BALANCES") {
          setError(t("staleBalancesError"));
          router.refresh();
          return;
        }
        if (data?.code === "NAMED_SPEND_EXCEEDS_GAP") {
          setError(t("validationSpendExceedsGap"));
          return;
        }
        setError(tCommon("errorGeneric"));
        return;
      }
      notifyDataChanged();
      router.push("/");
      router.refresh();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  if (accounts.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("emptyAccounts")}</p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <div className="space-y-1">
        <Link
          href="/more"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
          <span>{t("backToMore")}</span>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {/* Per-account balances */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("balancesTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {accounts.map((acc) => {
            const untrackedGap = liveGapByAccount.get(acc.id) ?? 0;
            const liveNamedErr = liveNamedSpendErrorByAccount.get(acc.id);
            const rawDiff = rawDiffByAccount.get(acc.id) ?? 0;
            const namedTotal = namedTotalByAccount.get(acc.id) ?? 0;
            const inputId = `${idPrefix}-acc-${acc.id}`;
            const errorId = `${inputId}-err`;
            const confirmId = `${idPrefix}-confirm-${acc.id}`;
            const isConfirmed = confirmedIds.has(acc.id);
            const fieldErr = fieldErrors[inputId];

            return (
              <div
                key={acc.id}
                className="space-y-2 border-b border-border pb-4 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <label
                    htmlFor={inputId}
                    className="min-w-0 break-words [overflow-wrap:anywhere] text-sm font-medium"
                  >
                    {acc.name} ·{" "}
                    {acc.type === "credit"
                      ? t("enteredCreditLabel", { currency: acc.currency })
                      : t("enteredLabel", { currency: acc.currency })}
                  </label>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t("calculatedLabel")}:{" "}
                    <Amount
                      minorUnits={acc.balanceMinor}
                      currency={acc.currency}
                    />
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <AmountInput
                    id={inputId}
                    currency={acc.currency}
                    value={enteredByAccount[acc.id] ?? ""}
                    aria-invalid={fieldErr ? "true" : "false"}
                    aria-describedby={fieldErr ? errorId : undefined}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEnteredByAccount((prev) => ({
                        ...prev,
                        [acc.id]: val,
                      }));
                      setConfirmedIds((prev) => {
                        const next = new Set(prev);
                        next.add(acc.id);
                        return next;
                      });
                      clearFieldError(inputId);
                    }}
                    className="min-h-11 max-w-xs text-base"
                  />
                  <label
                    htmlFor={confirmId}
                    className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-xs text-muted-foreground"
                  >
                    <input
                      id={confirmId}
                      type="checkbox"
                      checked={isConfirmed}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setConfirmedIds((prev) => {
                          const next = new Set(prev);
                          if (checked) next.add(acc.id);
                          else next.delete(acc.id);
                          return next;
                        });
                        clearFieldError(inputId);
                      }}
                      className="size-4 rounded border-input accent-primary"
                    />
                    <span>{t("confirmBalanceCheckbox")}</span>
                  </label>
                  {rawDiff === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      {t("noGap")}
                    </span>
                  ) : null}
                </div>

                {rawDiff !== 0 || liveNamedErr ? (
                  <div className="space-y-1.5">
                    <dl className="grid gap-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs sm:grid-cols-3">
                      <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
                        <dt className="text-muted-foreground">
                          {t("gapLabel")}
                        </dt>
                        <dd className="font-medium text-foreground">
                          {rawDiff > 0 ? "+" : ""}
                          <Amount
                            minorUnits={rawDiff}
                            currency={acc.currency}
                          />
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
                        <dt className="text-muted-foreground">
                          {t("namedAmountLabel")}
                        </dt>
                        <dd className="font-medium text-foreground">
                          <Amount
                            minorUnits={namedTotal}
                            currency={acc.currency}
                          />
                        </dd>
                      </div>
                      {!liveNamedErr ? (
                        <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
                          <dt className="text-muted-foreground">
                            {t("willRecordUntrackedLabel")}
                          </dt>
                          <dd className="font-semibold text-foreground">
                            {untrackedGap > 0 ? "+" : ""}
                            <Amount
                              minorUnits={untrackedGap}
                              currency={acc.currency}
                            />
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    {liveNamedErr ? (
                      <p role="alert" className="text-xs text-destructive">
                        {liveNamedErr}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {fieldErr ? (
                  <p id={errorId} className="text-xs text-destructive">
                    {fieldErr}
                  </p>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* Optional named spends */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">{t("namedSpendsTitle")}</CardTitle>
            <CardDescription>{t("namedSpendsDescription")}</CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={addNamedSpend}
            className="gap-1.5"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t("addNamedSpend")}</span>
          </Button>
        </CardHeader>
        {namedSpends.length > 0 ? (
          <CardContent className="space-y-4">
            {namedSpends.map((spend, idx) => {
              const accSelectId = `${idPrefix}-sp-acc-${idx}`;
              const accSelectErrId = `${accSelectId}-err`;
              const amtId = `${idPrefix}-sp-amt-${idx}`;
              const amtErrId = `${amtId}-err`;
              const spendCurrency =
                accounts.find((a) => a.id === spend.accountId)?.currency ??
                accounts[0]?.currency ??
                "EGP";
              const accSelectErr = fieldErrors[accSelectId];
              const amtErr = fieldErrors[amtId];

              return (
                <div
                  key={spend.key}
                  className="space-y-3 rounded-xl border border-border bg-muted/20 p-4"
                >
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={accSelectId}
                        className="block text-xs font-medium"
                      >
                        {t("spendAccountLabel")}
                      </label>
                      <select
                        id={accSelectId}
                        value={spend.accountId}
                        aria-invalid={accSelectErr ? "true" : "false"}
                        aria-describedby={
                          accSelectErr ? accSelectErrId : undefined
                        }
                        onChange={(e) => {
                          setNamedSpends((prev) =>
                            prev.map((item) =>
                              item.key === spend.key
                                ? { ...item, accountId: e.target.value }
                                : item,
                            ),
                          );
                          clearFieldError(accSelectId);
                          clearFieldError(amtId);
                        }}
                        className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
                      >
                        {accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({acc.currency})
                          </option>
                        ))}
                      </select>
                      {accSelectErr ? (
                        <p
                          id={accSelectErrId}
                          className="text-xs text-destructive"
                        >
                          {accSelectErr}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={amtId}
                        className="block text-xs font-medium"
                      >
                        {t("spendAmountLabel")}
                      </label>
                      <AmountInput
                        id={amtId}
                        currency={spendCurrency}
                        value={spend.amountInput}
                        aria-invalid={amtErr ? "true" : "false"}
                        aria-describedby={amtErr ? amtErrId : undefined}
                        onChange={(e) => {
                          setNamedSpends((prev) =>
                            prev.map((item) =>
                              item.key === spend.key
                                ? { ...item, amountInput: e.target.value }
                                : item,
                            ),
                          );
                          clearFieldError(amtId);
                        }}
                        placeholder="0.00"
                        className="min-h-11 text-base"
                      />
                      {amtErr ? (
                        <p id={amtErrId} className="text-xs text-destructive">
                          {amtErr}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-sp-cat-${idx}`}
                        className="block text-xs font-medium"
                      >
                        {t("spendCategoryLabel")}
                      </label>
                      <select
                        id={`${idPrefix}-sp-cat-${idx}`}
                        value={spend.categoryId}
                        onChange={(e) =>
                          setNamedSpends((prev) =>
                            prev.map((item) =>
                              item.key === spend.key
                                ? { ...item, categoryId: e.target.value }
                                : item,
                            ),
                          )
                        }
                        className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
                      >
                        {expenseCategories.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex items-end gap-3">
                    <div className="flex-1 space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-sp-note-${idx}`}
                        className="block text-xs font-medium"
                      >
                        {t("spendNoteLabel")}
                      </label>
                      <Input
                        id={`${idPrefix}-sp-note-${idx}`}
                        type="text"
                        maxLength={300}
                        value={spend.note}
                        onChange={(e) =>
                          setNamedSpends((prev) =>
                            prev.map((item) =>
                              item.key === spend.key
                                ? { ...item, note: e.target.value }
                                : item,
                            ),
                          )
                        }
                        placeholder={t("spendNotePlaceholder")}
                        className="min-h-11 text-base"
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("removeSpend")}
                      onClick={() =>
                        setNamedSpends((prev) =>
                          prev.filter((item) => item.key !== spend.key),
                        )
                      }
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        ) : null}
      </Card>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="submit"
          size="lg"
          disabled={submitting || hasLiveNamedSpendError}
          className="min-h-12 px-8"
        >
          {submitting ? t("submitting") : t("submitButton")}
        </Button>
      </div>
    </form>
  );
}
