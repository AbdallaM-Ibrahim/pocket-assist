import { redirect } from "next/navigation";
import { SignInForm } from "@/components/sign-in-form";
import { getSessionUser } from "@/server/api-auth";
import { isGoogleAuthEnabled } from "@/server/auth";

export default async function SignInPage() {
  const user = await getSessionUser();
  if (user) {
    redirect("/");
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-12">
      <SignInForm googleEnabled={isGoogleAuthEnabled()} />
    </main>
  );
}
