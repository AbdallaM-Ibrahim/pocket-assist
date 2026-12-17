import { NextResponse } from "next/server";
import { z } from "zod";
import { boundedIsoDateSchema } from "@/domain/dates";
import {
  currencyCodeSchema,
  positiveAmountMinorSchema,
  safeTextSchema,
  signedAmountMinorSchema,
} from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  createTransaction,
  getLastUsedAccountId,
  listTransactions,
} from "@/server/transactions";

const uuidSchema = z.string().uuid();

const createTransactionSchema = z
  .object({
    id: uuidSchema,
    accountId: uuidSchema,
    type: z.enum(["expense", "income", "transfer", "adjustment"]),
    amountMinor: signedAmountMinorSchema,
    categoryId: uuidSchema.nullable().optional(),
    occurredOn: boundedIsoDateSchema.optional(),
    note: safeTextSchema(500).nullable().optional(),
    destinationAccountId: uuidSchema.nullable().optional(),
    destinationAmountMinor: positiveAmountMinorSchema.nullable().optional(),
    originalAmountMinor: positiveAmountMinorSchema.nullable().optional(),
    originalCurrency: currencyCodeSchema.nullable().optional(),
  })
  .strict();

export async function GET(request: Request) {
  const auth = await requireApiUser();
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const accountIdParam = url.searchParams.get("accountId");
  const categoryIdParam = url.searchParams.get("categoryId");
  const untrackedParam = url.searchParams.get("untracked");
  const typeParam = url.searchParams.get("type");
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const cursorParam = url.searchParams.get("cursor") ?? undefined;
  const limitParam = url.searchParams.get("limit");

  if (accountIdParam && !uuidSchema.safeParse(accountIdParam).success) {
    return NextResponse.json({ error: "Invalid accountId" }, { status: 400 });
  }
  if (categoryIdParam && !uuidSchema.safeParse(categoryIdParam).success) {
    return NextResponse.json({ error: "Invalid categoryId" }, { status: 400 });
  }

  const parsedType = typeParam
    ? z
        .enum(["expense", "income", "transfer", "adjustment"])
        .safeParse(typeParam)
    : null;
  if (parsedType && !parsedType.success) {
    return NextResponse.json({ error: "Invalid type" }, { status: 400 });
  }

  if (fromParam && !boundedIsoDateSchema.safeParse(fromParam).success) {
    return NextResponse.json({ error: "Invalid from date" }, { status: 400 });
  }
  if (toParam && !boundedIsoDateSchema.safeParse(toParam).success) {
    return NextResponse.json({ error: "Invalid to date" }, { status: 400 });
  }

  let limit = 30;
  if (limitParam) {
    const n = Number(limitParam);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return NextResponse.json(
        { error: "limit must be an integer between 1 and 100" },
        { status: 400 },
      );
    }
    limit = n;
  }

  const untracked = untrackedParam === "1" || untrackedParam === "true";

  const [result, lastUsedAccountId] = await Promise.all([
    listTransactions(auth.user.id, {
      accountId: accountIdParam ?? undefined,
      categoryId: untracked ? undefined : (categoryIdParam ?? undefined),
      untracked,
      type: parsedType?.success ? parsedType.data : undefined,
      from: fromParam ?? undefined,
      to: toParam ?? undefined,
      cursor: cursorParam,
      limit,
    }),
    getLastUsedAccountId(auth.user.id),
  ]);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status },
    );
  }

  return NextResponse.json({
    transactions: result.transactions,
    nextCursor: result.nextCursor,
    lastUsedAccountId,
  });
}

export async function POST(request: Request) {
  const auth = await requireApiMutation(request, { expectJsonBody: true });
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseJsonBody(request, createTransactionSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await createTransaction(auth.user.id, parsed.data);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json(
    { transaction: result.transaction, idempotentReplay: !result.created },
    { status: result.created ? 201 : 200 },
  );
}
