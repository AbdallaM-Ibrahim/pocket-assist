import nodemailer from "nodemailer";
import enMessages from "../../messages/en.json";

interface SendOtpEmailParams {
  email: string;
  otp: string;
  type: "sign-in";
}

function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim());
}

function interpolateOtp(template: string, otp: string): string {
  return template.replaceAll("{otp}", otp);
}

export async function sendOtpEmail({
  email,
  otp,
  type,
}: SendOtpEmailParams): Promise<void> {
  const isProduction = process.env.NODE_ENV === "production";
  const subject = interpolateOtp(enMessages.auth.emailSubject, otp);
  const text = interpolateOtp(enMessages.auth.emailBody, otp);

  if (!isSmtpConfigured()) {
    if (isProduction) {
      throw new Error("SMTP_HOST is required in production to send sign-in emails.");
    }
    console.log(
      `\n[Pocket Assist Auth] Email OTP (${type}) for ${email}: ${otp}\n`,
    );
    return;
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === "true";
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    requireTLS: isProduction && !secure ? true : undefined,
    auth: user ? { user, pass } : undefined,
  });

  await transporter.sendMail({
    from: process.env.SMTP_FROM || "Pocket Assist <noreply@example.com>",
    to: email,
    subject,
    text,
  });
}
