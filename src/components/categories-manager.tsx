"use client";

import { ArrowLeft, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";
import { NameLengthCounter } from "@/components/name-length-counter";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { CategoryKind } from "@/domain/categories";
import type { ApiCategory } from "@/lib/api-types";
import { notifyDataChanged } from "@/lib/events";

interface CategoriesManagerProps {
  initialCategories: ApiCategory[];
}

export function CategoriesManager({
  initialCategories,
}: CategoriesManagerProps) {
  const t = useTranslations("categories");
  const tCommon = useTranslations("common");
  const formId = useId();

  const [categories, setCategories] =
    useState<ApiCategory[]>(initialCategories);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<CategoryKind>("expense");
  const [adding, setAdding] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const res = await fetch("/api/v1/categories");
    if (!res.ok) return;
    const data = (await res.json()) as { categories: ApiCategory[] };
    setCategories(data.categories);
  }

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmed = newName.trim();
    if (!trimmed) return;
    if (trimmed.length > 60) {
      setError(tCommon("nameTooLong", { max: 60 }));
      return;
    }

    setAdding(true);
    try {
      const res = await fetch("/api/v1/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed, kind: newKind }),
      });
      if (res.status === 409) {
        setError(t("errorDuplicate"));
        return;
      }
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      setNewName("");
      await reload();
      notifyDataChanged();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setAdding(false);
    }
  }

  async function handleRename(id: string) {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    if (trimmed.length > 60) {
      setError(tCommon("nameTooLong", { max: 60 }));
      return;
    }
    setError(null);
    setSavingId(id);
    try {
      const res = await fetch(`/api/v1/categories/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.status === 409) {
        setError(t("errorDuplicate"));
        return;
      }
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      setEditingId(null);
      await reload();
      notifyDataChanged();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    setSavingId(id);
    try {
      const res = await fetch(`/api/v1/categories/${id}`, {
        method: "DELETE",
      });
      if (res.status === 409) {
        setError(t("errorInUse"));
        return;
      }
      if (!res.ok) {
        setError(tCommon("errorGeneric"));
        return;
      }
      await reload();
      notifyDataChanged();
    } catch {
      setError(tCommon("errorGeneric"));
    } finally {
      setSavingId(null);
    }
  }

  const expenseCategories = categories.filter((c) => c.kind === "expense");
  const incomeCategories = categories.filter((c) => c.kind === "income");

  const renderList = (items: ApiCategory[]) => (
    <ul className="divide-y divide-border">
      {items.map((cat) => {
        const isEditing = editingId === cat.id;
        return (
          <li
            key={cat.id}
            className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            {isEditing ? (
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Input
                    type="text"
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    aria-label={t("nameLabel")}
                    aria-invalid={editingName.trim().length > 60 ? "true" : undefined}
                    className="min-h-10 text-base"
                  />
                  <Button
                    type="button"
                    size="icon"
                    disabled={savingId === cat.id}
                    onClick={() => handleRename(cat.id)}
                    aria-label={tCommon("save")}
                  >
                    <Check className="size-4" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => setEditingId(null)}
                    aria-label={tCommon("cancel")}
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </div>
                <NameLengthCounter value={editingName} max={60} />
              </div>
            ) : (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="min-w-0 break-words [overflow-wrap:anywhere] text-sm font-medium">
                    {cat.isSystem ? t("untrackedLabel") : cat.name}
                  </span>
                  {cat.isSystem ? (
                    <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {t("systemBadge")}
                    </span>
                  ) : null}
                </div>
                {!cat.isSystem ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        setEditingId(cat.id);
                        setEditingName(cat.name);
                        setError(null);
                      }}
                      aria-label={t("renameFor", { name: cat.name })}
                    >
                      <Pencil className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={savingId === cat.id}
                      onClick={() => handleDelete(cat.id)}
                      aria-label={t("deleteFor", { name: cat.name })}
                    >
                      <Trash2
                        className="size-4 text-muted-foreground hover:text-destructive"
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );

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
      </div>

      {/* Add category form */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("addTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleAdd}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <label
                htmlFor={`${formId}-name`}
                className="block text-sm font-medium"
              >
                {t("nameLabel")}
              </label>
              <Input
                id={`${formId}-name`}
                type="text"
                required
                value={newName}
                aria-invalid={newName.trim().length > 60 ? "true" : undefined}
                aria-describedby={
                  newName.trim().length > 60 ? `${formId}-name-err` : undefined
                }
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t("namePlaceholder")}
                className="min-h-11 text-base"
              />
              <NameLengthCounter
                value={newName}
                max={60}
                errorId={`${formId}-name-err`}
              />
            </div>

            <div className="space-y-1.5 sm:w-40">
              <label
                htmlFor={`${formId}-kind`}
                className="block text-sm font-medium"
              >
                {t("kindLabel")}
              </label>
              <select
                id={`${formId}-kind`}
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as CategoryKind)}
                className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="expense">{t("kindExpense")}</option>
                <option value="income">{t("kindIncome")}</option>
              </select>
            </div>

            <Button type="submit" disabled={adding} className="min-h-11 gap-1.5">
              <Plus className="size-4" aria-hidden="true" />
              <span>{t("addButton")}</span>
            </Button>
          </form>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("expenseTitle")}</CardTitle>
        </CardHeader>
        <CardContent>{renderList(expenseCategories)}</CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("incomeTitle")}</CardTitle>
        </CardHeader>
        <CardContent>{renderList(incomeCategories)}</CardContent>
      </Card>
    </div>
  );
}
