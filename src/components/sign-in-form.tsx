"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { sanitizeReturnPath } from "@/domain/notifications";
import { authClient } from "@/lib/auth-client";

export function SignInForm({
  googleEnabled,
  returnPath,
}: {
  googleEnabled: boolean;
  returnPath?: string | null;
}) {
  const router = useRouter();
  const t = useTranslations("auth");
  const safeNext = sanitizeReturnPath(returnPath) ?? "/";

  const [step, setStep] = useState<"email" | "otp">("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function mapAuthError(
    authError: { code?: string | null; status?: number | null },
    context: "send" | "verify" | "google",
  ): string {
    const code = authError.code?.toUpperCase() ?? "";
    if (
      authError.status === 429 ||
      code.includes("TOO_MANY") ||
      code.includes("RATE_LIMIT")
    ) {
      return t("errorTooManyAttempts");
    }
    if (
      context === "verify" ||
      code.includes("INVALID_OTP") ||
      code.includes("OTP_EXPIRED") ||
      code.includes("EXPIRED")
    ) {
      return t("errorInvalidCode");
    }
    return t("errorGeneric");
  }

  async function handleSendOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);

    try {
      const { error: authError } = await authClient.emailOtp.sendVerificationOtp(
        {
          email: email.trim(),
          type: "sign-in",
        },
      );

      if (authError) {
        setError(mapAuthError(authError, "send"));
        return;
      }

      setStep("otp");
    } catch {
      setError(t("errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function handleVerifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);

    try {
      const { error: authError } = await authClient.signIn.emailOtp({
        email: email.trim(),
        otp: otp.trim(),
      });

      if (authError) {
        setError(mapAuthError(authError, "verify"));
        return;
      }

      router.replace(safeNext);
      router.refresh();
    } catch {
      setError(t("errorGeneric"));
    } finally {
      setPending(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setPending(true);
    try {
      const { error: authError } = await authClient.signIn.social({
        provider: "google",
        callbackURL: safeNext,
      });
      if (authError) {
        setError(mapAuthError(authError, "google"));
        setPending(false);
      }
    } catch {
      setError(t("errorGeneric"));
      setPending(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="space-y-2">
        <CardTitle className="text-xl font-semibold">{t("title")}</CardTitle>
        <CardDescription>
          {step === "email" ? t("subtitle") : t("codeSent", { email })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {step === "email" ? (
          <form onSubmit={handleSendOtp} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="email"
                className="block text-sm font-medium text-foreground"
              >
                {t("emailLabel")}
              </label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("emailPlaceholder")}
                disabled={pending}
              />
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? t("sendingCode") : t("sendCode")}
            </Button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="otp"
                className="block text-sm font-medium text-foreground"
              >
                {t("codeLabel")}
              </label>
              <Input
                id="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                placeholder={t("codePlaceholder")}
                disabled={pending}
                className="font-mono tracking-widest"
              />
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <div className="space-y-2">
              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? t("verifying") : t("verifyCode")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full text-muted-foreground"
                disabled={pending}
                onClick={() => {
                  setStep("email");
                  setOtp("");
                  setError(null);
                }}
              >
                {t("useDifferentEmail")}
              </Button>
            </div>
          </form>
        )}

        {googleEnabled ? (
          <>
            <div className="relative flex items-center justify-center">
              <div className="h-px w-full bg-border" />
              <span className="bg-card px-3 text-xs text-muted-foreground">
                {t("orContinueWith")}
              </span>
              <div className="h-px w-full bg-border" />
            </div>

            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={handleGoogleSignIn}
              disabled={pending}
            >
              {t("continueWithGoogle")}
            </Button>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
