"use client";

import { Archive, ArchiveRestore, ArrowLeft, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Amount } from "@/components/amount";
import { AmountInput } from "@/components/amount-input";
import { NameLengthCounter } from "@/components/name-length-counter";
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
import {
  defaultIncludeInSpendable,
  type AccountType,
  type CreditBillingMode,
} from "@/domain/accounts";
import { deriveCreditLimitMinor } from "@/domain/credit";
import {
  getCurrencyFractionDigits,
  isSupportedCurrency,
  minorUnitsToDecimalString,
  parseDecimalToMinorUnits,
} from "@/domain/money";
import type { ApiAccount } from "@/lib/api-types";
import { DATA_CHANGED_EVENT, notifyDataChanged } from "@/lib/events";

const ACCOUNT_TYPES: readonly AccountType[] = [
  "cash",
  "debit",
  "credit",
  "wallet",
];

interface AccountsManagerProps {
  initialAccounts: ApiAccount[];
  initialTotalNetHomeMinor: number;
  homeCurrency: string;
  activeCurrencies: string[];
}

export function AccountsManager({
  initialAccounts,
  initialTotalNetHomeMinor,
  homeCurrency,
  activeCurrencies,
}: AccountsManagerProps) {
  const router = useRouter();
  const t = useTranslations("accounts");
  const tCommon = useTranslations("common");

  const [accounts, setAccounts] = useState<ApiAccount[]>(initialAccounts);
  const [totalNetHomeMinor, setTotalNetHomeMinor] = useState(
    initialTotalNetHomeMinor,
  );
  const [showArchived, setShowArchived] = useState(false);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ApiAccount | null>(null);

  // Form fields
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("cash");
  const [currency, setCurrency] = useState(homeCurrency);
  const [openingInput, setOpeningInput] = useState("0");
  const [includeInSpendable, setIncludeInSpendable] = useState(true);
  const [spendableTouched, setSpendableTouched] = useState(false);
  const [customRate, setCustomRate] = useState("");
  const [billingMode, setBillingMode] =
    useState<CreditBillingMode>("statement");
  const [creditLimitInput, setCreditLimitInput] = useState("");
  const [dueDayInput, setDueDayInput] = useState("25");
  const [dueAfterDaysInput, setDueAfterDaysInput] = useState("30");
  const [certAmountInput, setCertAmountInput] = useState("");
  const [certPercentInput, setCertPercentInput] = useState("");
  const [certEndDateInput, setCertEndDateInput] = useState("");
  const [certOpen, setCertOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const formIdPrefix = useId();

  const reload = useCallback(async (includeArch: boolean) => {
    const res = await fetch(
      `/api/v1/accounts?includeArchived=${includeArch ? "true" : "false"}`,
    );
    if (!res.ok) return;
    const data = (await res.json()) as {
      accounts: ApiAccount[];
      totalNetHomeMinor: number;
    };
    setAccounts(data.accounts);
    setTotalNetHomeMinor(data.totalNetHomeMinor);
  }, []);

  useEffect(() => {
    const handler = () => {
      void reload(showArchived);
    };
    window.addEventListener(DATA_CHANGED_EVENT, handler);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, handler);
  }, [reload, showArchived]);

  const openCreateModal = () => {
    setEditing(null);
    setName("");
    setType("cash");
    setCurrency(homeCurrency);
    setOpeningInput("0");
    setIncludeInSpendable(
      defaultIncludeInSpendable("cash", homeCurrency, homeCurrency),
    );
    setSpendableTouched(false);
    setCustomRate("");
    setBillingMode("statement");
    setCreditLimitInput("");
    setDueDayInput("25");
    setDueAfterDaysInput("30");
    setCertAmountInput("");
    setCertPercentInput("");
    setCertEndDateInput("");
    setCertOpen(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (acc: ApiAccount) => {
    const digits = getCurrencyFractionDigits(acc.currency);
    setEditing(acc);
    setName(acc.name);
    setType(acc.type);
    setCurrency(acc.currency);
    setOpeningInput(minorUnitsToDecimalString(acc.openingBalanceMinor, digits));
    setIncludeInSpendable(acc.includeInSpendable);
    setSpendableTouched(true);
    setCustomRate(acc.customRateToHome ?? "");
    setBillingMode(acc.creditBillingMode ?? "statement");
    setCreditLimitInput(
      acc.creditLimitMinor !== null
        ? minorUnitsToDecimalString(acc.creditLimitMinor, digits)
        : "",
    );
    setDueDayInput(String(acc.creditDueDay ?? 25));
    setDueAfterDaysInput(String(acc.creditDueAfterDays ?? 30));
    setCertAmountInput(
      acc.certificateAmountMinor !== null
        ? minorUnitsToDecimalString(acc.certificateAmountMinor, digits)
        : "",
    );
    setCertPercentInput(acc.certificatePercentage ?? "");
    setCertEndDateInput(acc.certificateEndDate ?? "");
    setCertOpen(
      acc.certificateAmountMinor !== null ||
        (acc.certificatePercentage !== null &&
          acc.certificatePercentage.trim().length > 0) ||
        acc.certificateEndDate !== null,
    );
    setFormError(null);
    setModalOpen(true);
  };

  const handleTypeChange = (nextType: AccountType) => {
    setType(nextType);
    if (!editing && !spendableTouched) {
      setIncludeInSpendable(
        defaultIncludeInSpendable(
          nextType,
          currency.trim().toUpperCase(),
          homeCurrency,
        ),
      );
    }
  };

  const handleCurrencyChange = (nextCurrency: string) => {
    const upper = nextCurrency.toUpperCase();
    setCurrency(upper);
    if (!editing && !spendableTouched) {
      setIncludeInSpendable(
        defaultIncludeInSpendable(type, upper.trim(), homeCurrency),
      );
    }
  };

  const derivedLimitPreview = useMemo(() => {
    if (type !== "credit") return null;
    const upperCurr = currency.trim().toUpperCase();
    if (!isSupportedCurrency(upperCurr)) return null;
    const certAmt = certAmountInput.trim()
      ? parseDecimalToMinorUnits(certAmountInput, upperCurr)
      : null;
    if (certAmt === null || !certPercentInput.trim()) return null;
    return deriveCreditLimitMinor({
      creditLimitMinor: null,
      certificateAmountMinor: certAmt,
      certificatePercentage: certPercentInput.trim(),
    });
  }, [type, currency, certAmountInput, certPercentInput]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(t("validationName"));
      return;
    }
    if (trimmedName.length > 100) {
      setFormError(tCommon("nameTooLong", { max: 100 }));
      return;
    }

    const upperCurr = currency.trim().toUpperCase();
    if (!isSupportedCurrency(upperCurr)) {
      setFormError(t("validationCurrency"));
      return;
    }

    const openingMinor = parseDecimalToMinorUnits(
      openingInput.trim() || "0",
      upperCurr,
    );
    if (openingMinor === null) {
      setFormError(t("validationAmount"));
      return;
    }

    let creditLimitMinor: number | null = null;
    let certAmountMinor: number | null = null;

    if (type === "credit") {
      if (creditLimitInput.trim()) {
        creditLimitMinor = parseDecimalToMinorUnits(
          creditLimitInput,
          upperCurr,
        );
        if (creditLimitMinor === null || creditLimitMinor < 0) {
          setFormError(t("validationAmount"));
          return;
        }
      }
      if (certAmountInput.trim()) {
        certAmountMinor = parseDecimalToMinorUnits(certAmountInput, upperCurr);
        if (certAmountMinor === null || certAmountMinor < 0) {
          setFormError(t("validationAmount"));
          return;
        }
      }
    }

    const payload = {
      name: trimmedName,
      type,
      currency: upperCurr,
      openingBalanceMinor: openingMinor,
      includeInSpendable,
      customRateToHome:
        upperCurr !== homeCurrency && customRate.trim()
          ? customRate.trim()
          : null,
      creditBillingMode: type === "credit" ? billingMode : null,
      creditLimitMinor: type === "credit" ? creditLimitMinor : null,
      creditDueDay:
        type === "credit" && billingMode === "statement"
          ? Math.min(31, Math.max(1, Number(dueDayInput) || 25))
          : null,
      creditDueAfterDays:
        type === "credit" && billingMode === "per_purchase"
          ? Math.min(365, Math.max(1, Number(dueAfterDaysInput) || 30))
          : null,
      certificateAmountMinor: type === "credit" ? certAmountMinor : null,
      certificatePercentage:
        type === "credit" && certPercentInput.trim()
          ? certPercentInput.trim()
          : null,
      certificateEndDate:
        type === "credit" && certEndDateInput.trim()
          ? certEndDateInput.trim()
          : null,
    };

    setSubmitting(true);
    try {
      const url = editing
        ? `/api/v1/accounts/${editing.id}`
        : "/api/v1/accounts";
      const method = editing ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        if (res.status === 409) {
          setFormError(t("errorLockedByTransactions"));
          return;
        }
        setFormError(tCommon("errorGeneric"));
        return;
      }

      setModalOpen(false);
      await reload(showArchived);
      notifyDataChanged();
      router.refresh();
    } catch {
      setFormError(tCommon("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleArchive(acc: ApiAccount) {
    setListError(null);
    const res = await fetch(`/api/v1/accounts/${acc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: !acc.archived }),
    });
    if (res.ok) {
      await reload(showArchived);
      notifyDataChanged();
      router.refresh();
      return;
    }
    if (res.status === 409) {
      const data = (await res.json().catch(() => null)) as {
        code?: string;
      } | null;
      if (data?.code === "CREDIT_OWES_MONEY") {
        setListError(t("errorCreditOwesMoney"));
        return;
      }
    }
    setListError(tCommon("errorGeneric"));
  }

  const groupedAccounts = useMemo(() => {
    const groups = new Map<AccountType, ApiAccount[]>();
    for (const accType of ACCOUNT_TYPES) {
      const items = accounts.filter((a) => a.type === accType);
      if (items.length > 0) {
        groups.set(accType, items);
      }
    }
    return groups;
  }, [accounts]);

  const typeLabel = (accType: AccountType) => {
    switch (accType) {
      case "cash":
        return t("typeCash");
      case "debit":
        return t("typeDebit");
      case "credit":
        return t("typeCredit");
      case "wallet":
        return t("typeWallet");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/more"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
            <span>{t("backToMore")}</span>
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        </div>
        <Button type="button" onClick={openCreateModal} className="gap-2">
          <Plus className="size-4" aria-hidden="true" />
          <span>{t("addAccount")}</span>
        </Button>
      </div>

      {listError ? (
        <p role="alert" className="text-sm text-destructive">
          {listError}
        </p>
      ) : null}

      {/* Total card */}
      <Card>
        <CardHeader className="pb-2">
          <CardDescription>
            {t("totalInHome", { currency: homeCurrency })}
          </CardDescription>
          <CardTitle className="text-3xl font-semibold tracking-tight">
            <Amount minorUnits={totalNetHomeMinor} currency={homeCurrency} />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => {
                const next = e.target.checked;
                setShowArchived(next);
                void reload(next);
              }}
              className="size-4 rounded border-input accent-primary"
            />
            <span>{t("showArchived")}</span>
          </label>
        </CardContent>
      </Card>

      {/* Grouped accounts list */}
      {accounts.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("emptyTitle")}</CardTitle>
            <CardDescription>{t("emptyDescription")}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="space-y-6">
          {ACCOUNT_TYPES.map((accType) => {
            const items = groupedAccounts.get(accType);
            if (!items || items.length === 0) return null;
            return (
              <section key={accType} className="space-y-3">
                <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
                  {typeLabel(accType)}
                </h2>
                <ul className="space-y-3">
                  {items.map((acc) => (
                    <li key={acc.id}>
                      <Card className={acc.archived ? "opacity-60" : undefined}>
                        <CardContent className="space-y-4 pt-5">
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-medium text-foreground">
                                  {acc.name}
                                </span>
                                <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-mono text-muted-foreground">
                                  {acc.currency}
                                </span>
                                {acc.includeInSpendable ? (
                                  <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground">
                                    {t("spendableBadge")}
                                  </span>
                                ) : null}
                                {acc.archived ? (
                                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                                    {t("archivedBadge")}
                                  </span>
                                ) : null}
                              </div>
                              {acc.effectiveRate?.source === "custom" ? (
                                <p className="text-xs text-muted-foreground">
                                  {t("customRateBadge", {
                                    rate: acc.effectiveRate.rate,
                                  })}
                                </p>
                              ) : acc.effectiveRate?.source === "daily" &&
                                acc.effectiveRate.date ? (
                                <p className="text-xs text-muted-foreground">
                                  {t("rateFromDate", {
                                    date: acc.effectiveRate.date,
                                  })}
                                </p>
                              ) : null}
                            </div>

                            <div className="shrink-0 text-end">
                              <div className="text-lg font-semibold">
                                {acc.type === "credit" ? (
                                  <span className="me-1.5 text-xs font-normal text-muted-foreground">
                                    {t("owedLabel")}
                                  </span>
                                ) : null}
                                <Amount
                                  minorUnits={acc.balanceMinor}
                                  currency={acc.currency}
                                />
                              </div>
                              {acc.currency !== homeCurrency &&
                              acc.balanceHomeMinor !== null ? (
                                <div className="text-xs text-muted-foreground">
                                  <Amount
                                    minorUnits={acc.balanceHomeMinor}
                                    currency={homeCurrency}
                                  />
                                </div>
                              ) : null}
                            </div>
                          </div>

                          {/* Credit account details */}
                          {acc.type === "credit" && acc.creditSummary ? (
                            <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5 text-sm">
                              {acc.creditSummary.mode === "statement" ? (
                                <div className="grid gap-3 sm:grid-cols-3">
                                  <div>
                                    <p className="text-xs text-muted-foreground">
                                      {t("statementDueLabel")}
                                    </p>
                                    <p className="font-medium">
                                      <Amount
                                        minorUnits={
                                          acc.creditSummary.statementDueMinor
                                        }
                                        currency={acc.currency}
                                      />
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                      {acc.creditSummary.statementDueDate
                                        ? t("dueOnDate", {
                                            date: acc.creditSummary
                                              .statementDueDate,
                                          })
                                        : t("noStatementDue")}
                                      {acc.creditSummary.hasOverdueStatement ? (
                                        <span className="ms-1.5 rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
                                          {t("overdueBadge")}
                                        </span>
                                      ) : null}
                                    </p>
                                    {acc.creditSummary
                                      .totalUnpaidStatementsMinor >
                                    acc.creditSummary.statementDueMinor ? (
                                      <p className="mt-1 text-xs text-muted-foreground">
                                        {t("totalUnpaidStatementsLabel")}:{" "}
                                        <Amount
                                          minorUnits={
                                            acc.creditSummary
                                              .totalUnpaidStatementsMinor
                                          }
                                          currency={acc.currency}
                                        />
                                      </p>
                                    ) : null}
                                  </div>
                                  <div>
                                    <p className="text-xs text-muted-foreground">
                                      {t("currentCycleLabel")}
                                    </p>
                                    <p className="font-medium">
                                      <Amount
                                        minorUnits={
                                          acc.creditSummary
                                            .currentCycleUnsettledMinor
                                        }
                                        currency={acc.currency}
                                      />
                                    </p>
                                  </div>
                                  {acc.creditSummary.remainingLimitMinor !==
                                  null ? (
                                    <div>
                                      <p className="text-xs text-muted-foreground">
                                        {t("remainingLimitLabel")}
                                      </p>
                                      <p className="font-medium">
                                        <Amount
                                          minorUnits={
                                            acc.creditSummary
                                              .remainingLimitMinor
                                          }
                                          currency={acc.currency}
                                        />
                                      </p>
                                    </div>
                                  ) : null}
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  <div className="grid gap-3 sm:grid-cols-2">
                                    <div>
                                      <p className="text-xs text-muted-foreground">
                                        {t("nextDueLabel")}
                                      </p>
                                      {acc.creditSummary.nextDueDate ? (
                                        <>
                                          <p className="font-medium">
                                            <Amount
                                              minorUnits={
                                                acc.creditSummary
                                                  .nextDueAmountMinor
                                              }
                                              currency={acc.currency}
                                            />
                                          </p>
                                          <p className="text-xs text-muted-foreground">
                                            {t("dueOnDate", {
                                              date: acc.creditSummary
                                                .nextDueDate,
                                            })}
                                          </p>
                                        </>
                                      ) : (
                                        <p className="text-xs text-muted-foreground">
                                          {t("noOpenPurchases")}
                                        </p>
                                      )}
                                    </div>
                                    {acc.creditSummary.remainingLimitMinor !==
                                    null ? (
                                      <div>
                                        <p className="text-xs text-muted-foreground">
                                          {t("remainingLimitLabel")}
                                        </p>
                                        <p className="font-medium">
                                          <Amount
                                            minorUnits={
                                              acc.creditSummary
                                                .remainingLimitMinor
                                            }
                                            currency={acc.currency}
                                          />
                                        </p>
                                      </div>
                                    ) : null}
                                  </div>

                                  {acc.creditSummary.openPurchases.length >
                                  0 ? (
                                    <div className="space-y-1.5 border-t border-border pt-2.5">
                                      <p className="text-xs font-medium text-muted-foreground">
                                        {t("openPurchasesTitle")}
                                      </p>
                                      <ul className="space-y-1">
                                        {acc.creditSummary.openPurchases.map(
                                          (item, idx) => (
                                            <li
                                              key={item.transactionId ?? idx}
                                              className="flex items-center justify-between text-xs"
                                            >
                                              <span className="text-muted-foreground">
                                                {t("openPurchaseItem", {
                                                  date: item.dueDate,
                                                })}
                                              </span>
                                              <Amount
                                                minorUnits={
                                                  item.remainingAmountMinor
                                                }
                                                currency={acc.currency}
                                              />
                                            </li>
                                          ),
                                        )}
                                      </ul>
                                    </div>
                                  ) : null}
                                </div>
                              )}

                              {acc.certificateEndDate ? (
                                <p className="border-t border-border pt-2 text-xs text-muted-foreground">
                                  {t("certificateEndsLabel", {
                                    date: acc.certificateEndDate,
                                  })}
                                </p>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openEditModal(acc)}
                              aria-label={t("editAccountFor", {
                                name: acc.name,
                              })}
                            >
                              <Pencil
                                className="size-3.5"
                                aria-hidden="true"
                              />
                              <span>{tCommon("edit")}</span>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => handleToggleArchive(acc)}
                              aria-label={
                                acc.archived
                                  ? t("unarchiveAccountFor", { name: acc.name })
                                  : t("archiveAccountFor", { name: acc.name })
                              }
                            >
                              {acc.archived ? (
                                <ArchiveRestore
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Archive
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                              )}
                              <span>
                                {acc.archived
                                  ? t("unarchiveAccount")
                                  : t("archiveAccount")}
                              </span>
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {/* Add / Edit Account Modal */}
      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? t("editAccount") : t("addAccount")}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor={`${formIdPrefix}-name`}
              className="block text-sm font-medium"
            >
              {t("nameLabel")}
            </label>
            <Input
              id={`${formIdPrefix}-name`}
              type="text"
              required
              value={name}
              aria-invalid={name.trim().length > 100 ? "true" : undefined}
              aria-describedby={
                name.trim().length > 100
                  ? `${formIdPrefix}-name-err`
                  : undefined
              }
              onChange={(e) => setName(e.target.value)}
              placeholder={t("namePlaceholder")}
              className="min-h-11 text-base"
            />
            <NameLengthCounter
              value={name}
              max={100}
              errorId={`${formIdPrefix}-name-err`}
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("typeLabel")}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {ACCOUNT_TYPES.map((accType) => (
                <label
                  key={accType}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 text-sm"
                >
                  <input
                    type="radio"
                    name="accountType"
                    value={accType}
                    checked={type === accType}
                    onChange={() => handleTypeChange(accType)}
                    className="accent-primary"
                  />
                  <span>{typeLabel(accType)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${formIdPrefix}-currency`}
                className="block text-sm font-medium"
              >
                {t("currencyLabel")}
              </label>
              <select
                id={`${formIdPrefix}-currency`}
                value={currency}
                onChange={(e) => handleCurrencyChange(e.target.value)}
                className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-base uppercase text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {Array.from(new Set([...activeCurrencies, currency]))
                  .filter(Boolean)
                  .map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${formIdPrefix}-opening`}
                className="block text-sm font-medium"
              >
                {type === "credit"
                  ? t("openingBalanceCreditLabel")
                  : t("openingBalanceLabel")}
              </label>
              <AmountInput
                id={`${formIdPrefix}-opening`}
                currency={currency}
                value={openingInput}
                onChange={(e) => setOpeningInput(e.target.value)}
                className="min-h-11 text-base"
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <input
              id={`${formIdPrefix}-spendable`}
              type="checkbox"
              checked={includeInSpendable}
              onChange={(e) => {
                setSpendableTouched(true);
                setIncludeInSpendable(e.target.checked);
              }}
              className="size-4 rounded border-input accent-primary"
            />
            <label
              htmlFor={`${formIdPrefix}-spendable`}
              className="text-sm font-medium"
            >
              {t("includeInSpendableLabel")}
            </label>
          </div>

          {currency.trim().toUpperCase() !== homeCurrency ? (
            <div className="space-y-1.5">
              <label
                htmlFor={`${formIdPrefix}-rate`}
                className="block text-sm font-medium"
              >
                {t("customRateLabel", { homeCurrency })}
              </label>
              <Input
                id={`${formIdPrefix}-rate`}
                type="text"
                inputMode="decimal"
                value={customRate}
                onChange={(e) => setCustomRate(e.target.value)}
                placeholder="e.g. 50.25"
                className="min-h-11 text-base"
              />
              <p className="text-xs text-muted-foreground">
                {t("customRateHint")}
              </p>
            </div>
          ) : null}

          {/* Credit-only fields */}
          {type === "credit" ? (
            <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
              <h2 className="text-sm font-semibold">
                {t("creditSectionTitle")}
              </h2>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">
                  {t("billingModeLabel")}
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 text-sm">
                    <input
                      type="radio"
                      name="billingMode"
                      value="statement"
                      checked={billingMode === "statement"}
                      onChange={() => setBillingMode("statement")}
                      className="accent-primary"
                    />
                    <span>{t("billingModeStatement")}</span>
                  </label>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-input px-3 text-sm">
                    <input
                      type="radio"
                      name="billingMode"
                      value="per_purchase"
                      checked={billingMode === "per_purchase"}
                      onChange={() => setBillingMode("per_purchase")}
                      className="accent-primary"
                    />
                    <span>{t("billingModePerPurchase")}</span>
                  </label>
                </div>
              </fieldset>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor={`${formIdPrefix}-limit`}
                    className="block text-sm font-medium"
                  >
                    {t("creditLimitLabel")}
                  </label>
                  <AmountInput
                    id={`${formIdPrefix}-limit`}
                    currency={currency}
                    value={creditLimitInput}
                    onChange={(e) => setCreditLimitInput(e.target.value)}
                    placeholder="0.00"
                    className="min-h-11 text-base"
                  />
                </div>

                {billingMode === "statement" ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${formIdPrefix}-dueday`}
                      className="block text-sm font-medium"
                    >
                      {t("dueDayLabel")}
                    </label>
                    <Input
                      id={`${formIdPrefix}-dueday`}
                      type="text"
                      inputMode="numeric"
                      value={dueDayInput}
                      onChange={(e) => setDueDayInput(e.target.value)}
                      className="min-h-11 text-base"
                    />
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${formIdPrefix}-dueafter`}
                      className="block text-sm font-medium"
                    >
                      {t("dueAfterDaysLabel")}
                    </label>
                    <Input
                      id={`${formIdPrefix}-dueafter`}
                      type="text"
                      inputMode="numeric"
                      value={dueAfterDaysInput}
                      onChange={(e) => setDueAfterDaysInput(e.target.value)}
                      className="min-h-11 text-base"
                    />
                  </div>
                )}
              </div>

              <details
                open={certOpen}
                onToggle={(e) => setCertOpen(e.currentTarget.open)}
                className="rounded-lg border border-border bg-background/60"
              >
                <summary className="cursor-pointer select-none px-3.5 py-2.5 text-sm font-medium text-foreground hover:bg-muted/40">
                  {t("certificateSectionToggle")}
                </summary>
                <div className="space-y-4 border-t border-border p-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${formIdPrefix}-cert-amt`}
                        className="block text-sm font-medium"
                      >
                        {t("certificateAmountLabel")}
                      </label>
                      <AmountInput
                        id={`${formIdPrefix}-cert-amt`}
                        currency={currency}
                        value={certAmountInput}
                        onChange={(e) => setCertAmountInput(e.target.value)}
                        placeholder="0.00"
                        className="min-h-11 text-base"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${formIdPrefix}-cert-pct`}
                        className="block text-sm font-medium"
                      >
                        {t("certificatePercentageLabel")}
                      </label>
                      <Input
                        id={`${formIdPrefix}-cert-pct`}
                        type="text"
                        inputMode="decimal"
                        value={certPercentInput}
                        onChange={(e) => setCertPercentInput(e.target.value)}
                        placeholder="80"
                        className="min-h-11 text-base"
                      />
                    </div>
                  </div>

                  {derivedLimitPreview !== null ? (
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span>{t("derivedLimitHint")}</span>
                      <Amount
                        minorUnits={derivedLimitPreview}
                        currency={currency.trim().toUpperCase()}
                      />
                    </p>
                  ) : null}

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${formIdPrefix}-cert-end`}
                      className="block text-sm font-medium"
                    >
                      {t("certificateEndDateLabel")}
                    </label>
                    <Input
                      id={`${formIdPrefix}-cert-end`}
                      type="date"
                      value={certEndDateInput}
                      onChange={(e) => setCertEndDateInput(e.target.value)}
                      className="min-h-11 text-base"
                    />
                  </div>
                </div>
              </details>
            </div>
          ) : null}

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setModalOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? tCommon("saving") : tCommon("save")}
            </Button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
