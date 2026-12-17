export const DEFAULT_LOCALE = "en" as const;

const RTL_LOCALES = new Set(["ar", "he", "fa", "ur"]);

export function getLocaleDirection(locale: string): "ltr" | "rtl" {
  const base = locale.split("-")[0]?.toLowerCase() ?? "en";
  return RTL_LOCALES.has(base) ? "rtl" : "ltr";
}
