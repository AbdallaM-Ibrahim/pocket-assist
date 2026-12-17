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
import { computeCatchUpAdjustments } from "@/domain/plan";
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

  const [namedSpends, setNamedSpends] = useState<NamedSpendDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const expenseCategories = useMemo(
    () => categories.filter((c) => c.kind === "expense" && !c.isSystem),
    [categories],
  );

  // Live gap calculation using the shared domain rule
  const liveGapByAccount = useMemo(() => {
    const accInputs = accounts.map((acc) => {
      const parsed = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      return {
        accountId: acc.id,
        type: acc.type,
        calculatedBalanceMinor: acc.balanceMinor,
        enteredBalanceMinor: parsed ?? acc.balanceMinor,
      };
    });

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

    const adjustments = computeCatchUpAdjustments(accInputs, parsedSpends);
    return new Map(
      adjustments.map((a) => [a.accountId, a.adjustmentAmountMinor]),
    );
  }, [accounts, enteredByAccount, namedSpends]);

  function addNamedSpend() {
    if (accounts.length === 0) return;
    setNamedSpends((prev) => [
      ...prev,
      {
        key: crypto.randomUUID(),
        accountId: accounts[0].id,
        amountInput: "",
        categoryId: expenseCategories[0]?.id ?? "",
        note: "",
      },
    ]);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const accountPayload: { accountId: string; enteredBalanceMinor: number }[] =
      [];
    for (const acc of accounts) {
      const minor = parseDecimalToMinorUnits(
        enteredByAccount[acc.id] ?? "",
        acc.currency,
      );
      if (minor === null) {
        setError(tCommon("errorGeneric"));
        return;
      }
      accountPayload.push({ accountId: acc.id, enteredBalanceMinor: minor });
    }

    const spendPayload: {
      accountId: string;
      amountMinor: number;
      categoryId: string | null;
      note: string | null;
    }[] = [];
    for (const s of namedSpends) {
      const acc = accounts.find((a) => a.id === s.accountId);
      if (!acc) continue;
      if (!s.amountInput.trim()) continue;
      const minor = parseDecimalToMinorUnits(s.amountInput, acc.currency);
      if (!minor || minor <= 0) {
        setError(tCommon("errorGeneric"));
        return;
      }
      spendPayload.push({
        accountId: s.accountId,
        amountMinor: minor,
        categoryId: s.categoryId || null,
        note: s.note.trim() || null,
      });
    }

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
    <form onSubmit={handleSubmit} className="space-y-6">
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
            const gap = liveGapByAccount.get(acc.id) ?? 0;
            const inputId = `${idPrefix}-acc-${acc.id}`;
            return (
              <div
                key={acc.id}
                className="space-y-2 border-b border-border pb-4 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <label htmlFor={inputId} className="text-sm font-medium">
                    {acc.name} ·{" "}
                    {acc.type === "credit"
                      ? t("enteredCreditLabel", { currency: acc.currency })
                      : t("enteredLabel", { currency: acc.currency })}
                  </label>
                  <span className="text-xs text-muted-foreground">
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
                    required
                    value={enteredByAccount[acc.id] ?? ""}
                    onChange={(e) =>
                      setEnteredByAccount((prev) => ({
                        ...prev,
                        [acc.id]: e.target.value,
                      }))
                    }
                    className="min-h-11 max-w-xs text-base"
                  />
                  <span className="text-xs text-muted-foreground">
                    {gap === 0 ? (
                      t("noGap")
                    ) : (
                      <>
                        {t("gapLabel")}: {gap > 0 ? "+" : ""}
                        <Amount minorUnits={gap} currency={acc.currency} />
                      </>
                    )}
                  </span>
                </div>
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
            {namedSpends.map((spend, idx) => (
              <div
                key={spend.key}
                className="space-y-3 rounded-xl border border-border bg-muted/20 p-4"
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-sp-acc-${idx}`}
                      className="block text-xs font-medium"
                    >
                      {t("spendAccountLabel")}
                    </label>
                    <select
                      id={`${idPrefix}-sp-acc-${idx}`}
                      value={spend.accountId}
                      onChange={(e) =>
                        setNamedSpends((prev) =>
                          prev.map((item) =>
                            item.key === spend.key
                              ? { ...item, accountId: e.target.value }
                              : item,
                          ),
                        )
                      }
                      className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground"
                    >
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({acc.currency})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-sp-amt-${idx}`}
                      className="block text-xs font-medium"
                    >
                      {t("spendAmountLabel")}
                    </label>
                    <AmountInput
                      id={`${idPrefix}-sp-amt-${idx}`}
                      value={spend.amountInput}
                      onChange={(e) =>
                        setNamedSpends((prev) =>
                          prev.map((item) =>
                            item.key === spend.key
                              ? { ...item, amountInput: e.target.value }
                              : item,
                          ),
                        )
                      }
                      placeholder="0.00"
                      className="min-h-11 text-base"
                    />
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
            ))}
          </CardContent>
        ) : null}
      </Card>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" size="lg" disabled={submitting} className="min-h-12 px-8">
          {submitting ? t("submitting") : t("submitButton")}
        </Button>
      </div>
    </form>
  );
}
