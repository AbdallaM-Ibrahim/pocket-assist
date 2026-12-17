import { redirect } from "next/navigation";
import { SignInForm } from "@/components/sign-in-form";
import { sanitizeReturnPath } from "@/domain/notifications";
import { getSessionUser } from "@/server/api-auth";
import { isGoogleAuthEnabled } from "@/server/auth";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const returnPath = sanitizeReturnPath(params.next);

  const user = await getSessionUser();
  if (user) {
    redirect(returnPath ?? "/");
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-12">
      <SignInForm
        googleEnabled={isGoogleAuthEnabled()}
        returnPath={returnPath}
      />
    </main>
  );
}
