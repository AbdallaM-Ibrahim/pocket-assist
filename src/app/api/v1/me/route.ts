import { NextResponse } from "next/server";
import { z } from "zod";
import { getTodayInTimeZone, timeZoneSchema } from "@/domain/dates";
import {
  currencyCodeSchema,
  nonNegativeAmountMinorSchema,
} from "@/domain/money";
import {
  parseJsonBody,
  requireApiMutation,
  requireApiUser,
} from "@/server/api-auth";
import {
  getOrCreateUserSettings,
  resolveEffectiveTimeZone,
  updateUserSettings,
} from "@/server/users";

const updateSettingsSchema = z
  .object({
    homeCurrency: currencyCodeSchema.optional(),
    activeCurrencies: z.array(currencyCodeSchema).min(1).max(200).optional(),
    locale: z.enum(["en"]).optional(),
    timezone: timeZoneSchema.optional(),
    hideAmounts: z.boolean().optional(),
    minimumMonthlySavingMinor: nonNegativeAmountMinorSchema.optional(),
  })
  .strict();

export async function GET() {
  const authResult = await requireApiUser();
  if (!authResult.ok) {
    return authResult.response;
  }

  const settings = await getOrCreateUserSettings(authResult.user.id);

  return NextResponse.json({
    user: {
      id: authResult.user.id,
      email: authResult.user.email,
      name: authResult.user.name,
      image: authResult.user.image ?? null,
    },
    settings: {
      homeCurrency: settings.homeCurrency,
      activeCurrencies: settings.activeCurrencies,
      locale: settings.locale,
      timezone: settings.timezone,
      effectiveTimezone: resolveEffectiveTimeZone(settings.timezone),
      todayIso: getTodayInTimeZone(settings.timezone),
      hideAmounts: settings.hideAmounts,
      minimumMonthlySavingMinor: settings.minimumMonthlySavingMinor,
      lastCatchUpAt: settings.lastCatchUpAt?.toISOString() ?? null,
    },
  });
}

export async function PATCH(request: Request) {
  const authResult = await requireApiMutation(request, {
    expectJsonBody: true,
  });
  if (!authResult.ok) {
    return authResult.response;
  }

  const parsed = await parseJsonBody(request, updateSettingsSchema, {
    rejectEmptyObject: true,
  });
  if (!parsed.ok) {
    return parsed.response;
  }

  const result = await updateUserSettings(authResult.user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }

  return NextResponse.json({
    settings: {
      homeCurrency: result.settings.homeCurrency,
      activeCurrencies: result.settings.activeCurrencies,
      locale: result.settings.locale,
      timezone: result.settings.timezone,
      effectiveTimezone: resolveEffectiveTimeZone(result.settings.timezone),
      todayIso: getTodayInTimeZone(result.settings.timezone),
      hideAmounts: result.settings.hideAmounts,
      minimumMonthlySavingMinor: result.settings.minimumMonthlySavingMinor,
      lastCatchUpAt: result.settings.lastCatchUpAt?.toISOString() ?? null,
    },
    clearedCustomRateAccounts: result.clearedCustomRateAccounts,
  });
}
