import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function OfflinePage() {
  const tApp = await getTranslations("app");
  const tHeader = await getTranslations("header");

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-6 py-12 text-center">
      <div className="w-full space-y-4 rounded-2xl border border-border bg-card p-6">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {tApp("name")}
        </p>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {tHeader("offlineBadge")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {tHeader("offlineStatus")}
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:opacity-90"
          >
            {tApp("name")}
          </Link>
        </div>
      </div>
    </main>
  );
}
