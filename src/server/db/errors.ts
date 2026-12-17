/**
 * Extracts a PostgreSQL SQLSTATE error code (e.g. "23505", "23503") from a
 * Drizzle or node-postgres error, walking `.cause` chains safely.
 */
export function getPgErrorCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth++) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && /^[0-9A-Z]{5}$/.test(record.code)) {
      return record.code;
    }
    current = record.cause;
  }
  return undefined;
}
