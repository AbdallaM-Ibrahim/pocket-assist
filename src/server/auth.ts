import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { emailOTP } from "better-auth/plugins";
import { db } from "./db";
import * as schema from "./db/schema";
import { sendOtpEmail } from "./email";

const INSECURE_PLACEHOLDER_SECRET = "replace-with-a-long-random-secret";

export function isGoogleAuthEnabled(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

function resolveAuthSecret(): string | undefined {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (process.env.NODE_ENV === "production") {
    if (
      !secret ||
      secret.length < 32 ||
      secret === INSECURE_PLACEHOLDER_SECRET
    ) {
      throw new Error(
        "BETTER_AUTH_SECRET must be set to a random string of at least 32 characters in production.",
      );
    }
  }
  return secret;
}

function resolveBaseUrl(): string | undefined {
  const raw = process.env.BETTER_AUTH_URL?.trim();
  if (!raw) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("BETTER_AUTH_URL must be a valid http(s) URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `BETTER_AUTH_URL must use http: or https: protocol, received "${parsed.protocol}".`,
    );
  }
  return raw;
}

function createAuth() {
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const secret = resolveAuthSecret();
  const baseURL = resolveBaseUrl();

  return betterAuth({
    baseURL,
    secret,
    disabledPaths: [
      "/email-otp/request-password-reset",
      "/forget-password/email-otp",
      "/email-otp/reset-password",
    ],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema,
    }),
    socialProviders:
      googleClientId && googleClientSecret
        ? {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
            },
          }
        : undefined,
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in") {
            return;
          }
          await sendOtpEmail({ email, otp, type });
        },
      }),
      nextCookies(),
    ],
  });
}

type AuthInstance = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as {
  betterAuthInstance?: AuthInstance;
};

export function getAuth(): AuthInstance {
  if (!globalForAuth.betterAuthInstance) {
    globalForAuth.betterAuthInstance = createAuth();
  }
  return globalForAuth.betterAuthInstance;
}

export type AuthSession = AuthInstance["$Infer"]["Session"];
