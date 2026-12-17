import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { cache } from "react";
import type { z } from "zod";
import { getAuth, type AuthSession } from "./auth";

export const MAX_JSON_BODY_BYTES = 16_384; // 16 KiB
export const EXPECTED_USER_ID_HEADER = "x-expected-user-id";

type ApiAuthResult =
  | { ok: true; session: AuthSession["session"]; user: AuthSession["user"] }
  | { ok: false; response: NextResponse };

type GuardResult = { ok: true } | { ok: false; response: NextResponse };

type JsonParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: NextResponse };

function getConfiguredAppOrigin(): string | null {
  const configured =
    process.env.BETTER_AUTH_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    "http://localhost:3000";
  try {
    const parsed = new URL(configured);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

/**
 * Shared CSRF + Content-Type + size guard for every state-changing /api/v1/* request.
 * Rejects unless:
 * 1. The Origin header equals the configured app origin (BETTER_AUTH_URL).
 * 2. When a Content-Type header is sent or the request has a body (or expects JSON),
 *    the Content-Type media type is application/json.
 * 3. Content-Length (if provided) does not exceed `maxBytes`.
 */
export function checkMutationGuard(
  request: Request,
  options?: { expectJsonBody?: boolean; maxBytes?: number },
): GuardResult {
  const expectedOrigin = getConfiguredAppOrigin();
  const originHeader = request.headers.get("origin");

  if (!expectedOrigin || !originHeader || originHeader !== expectedOrigin) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid or missing Origin header" },
        { status: 403 },
      ),
    };
  }

  const contentType = request.headers.get("content-type");
  const contentLengthHeader = request.headers.get("content-length");
  const transferEncoding = request.headers.get("transfer-encoding");
  const parsedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
  const hasBody =
    (Number.isFinite(parsedLength) && parsedLength > 0) ||
    Boolean(transferEncoding);

  if (request.method === "DELETE") {
    if (hasBody || contentType !== null) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "DELETE requests must not include a body" },
          { status: 400 },
        ),
      };
    }
    return { ok: true };
  }

  const expectJsonBody = options?.expectJsonBody ?? false;
  if (contentType !== null) {
    if (!isJsonContentType(contentType)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Content-Type must be application/json" },
          { status: 415 },
        ),
      };
    }
  } else if (hasBody || expectJsonBody) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Content-Type must be application/json" },
        { status: 415 },
      ),
    };
  }

  const maxBytes = options?.maxBytes ?? MAX_JSON_BODY_BYTES;
  if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Request body too large" },
        { status: 413 },
      ),
    };
  }

  return { ok: true };
}

/**
 * Resolves the authenticated session user for /api/v1/* route handlers.
 * Always returns 401 when no valid session exists, so route handlers never
 * accept a user id from the client.
 */
export async function requireApiUser(): Promise<ApiAuthResult> {
  const result = await getAuth().api.getSession({
    headers: await headers(),
  });

  if (!result?.user || !result.session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  return {
    ok: true,
    session: result.session,
    user: result.user,
  };
}

/**
 * Combined CSRF/Content-Type guard + session authentication for all
 * state-changing /api/v1/* route handlers (POST, PATCH, PUT, DELETE).
 */
export async function requireApiMutation(
  request: Request,
  options?: { expectJsonBody?: boolean; maxBytes?: number },
): Promise<ApiAuthResult> {
  const guard = checkMutationGuard(request, options);
  if (!guard.ok) {
    return guard;
  }
  if (request.method === "DELETE" && request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await reader.cancel();
          return {
            ok: false,
            response: NextResponse.json(
              { error: "DELETE requests must not include a body" },
              { status: 400 },
            ),
          };
        }
      }
    } catch {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Failed to read request body" },
          { status: 400 },
        ),
      };
    } finally {
      reader.releaseLock();
    }
  }
  const authResult = await requireApiUser();
  if (!authResult.ok) {
    return authResult;
  }

  // O1: Reject offline-originated or replayed mutations when the expected user header
  // does not match the authenticated session user.
  const expectedUserId = request.headers.get(EXPECTED_USER_ID_HEADER)?.trim();
  if (expectedUserId && expectedUserId !== authResult.user.id) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Session user mismatch",
          code: "SESSION_USER_MISMATCH",
        },
        { status: 409 },
      ),
    };
  }

  return authResult;
}

async function readBoundedBodyText(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: string }
> {
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Request body too large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Failed to read request body" };
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(combined) };
}

/**
 * Reads through a bounded stream (stopping at `maxBytes` without buffering
 * unbounded payloads), parses, and Zod-validates a JSON request body.
 */
export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  options?: { maxBytes?: number; rejectEmptyObject?: boolean },
): Promise<JsonParseResult<T>> {
  const maxBytes = options?.maxBytes ?? MAX_JSON_BODY_BYTES;

  const readResult = await readBoundedBodyText(request, maxBytes);
  if (!readResult.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: readResult.error },
        { status: readResult.status },
      ),
    };
  }
  const rawText = readResult.text;

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400 },
      ),
    };
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        { status: 400 },
      ),
    };
  }

  if (
    options?.rejectEmptyObject &&
    typeof parsed.data === "object" &&
    parsed.data !== null &&
    Object.keys(parsed.data as Record<string, unknown>).length === 0
  ) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "At least one field must be provided" },
        { status: 400 },
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Resolves the current session user in Server Components (cached per request).
 */
export const getSessionUser = cache(
  async (): Promise<AuthSession["user"] | null> => {
    const result = await getAuth().api.getSession({
      headers: await headers(),
    });
    return result?.user ?? null;
  },
);
