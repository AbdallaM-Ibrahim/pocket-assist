import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const userSettings = pgTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  homeCurrency: text("home_currency").notNull().default("EGP"),
  activeCurrencies: text("active_currencies")
    .array()
    .notNull()
    .default(sql`ARRAY['EGP','USD','EUR']::text[]`),
  locale: text("locale").notNull().default("en"),
  timezone: text("timezone"),
  hideAmounts: boolean("hide_amounts").notNull().default(false),
  minimumMonthlySavingMinor: bigint("minimum_monthly_saving_minor", {
    mode: "number",
  })
    .notNull()
    .default(0),
  lastCatchUpAt: timestamp("last_catch_up_at", { withTimezone: true }),
  onboardingCompletedAt: timestamp("onboarding_completed_at", {
    withTimezone: true,
  }),
  dismissedRecapWeek: text("dismissed_recap_week"),
  lastCelebratedGoalMilestone: integer("last_celebrated_goal_milestone")
    .notNull()
    .default(0),
  lastCelebratedStreakMilestone: integer("last_celebrated_streak_milestone")
    .notNull()
    .default(0),
  notifyCheckIn: boolean("notify_check_in").notNull().default(true),
  notifyCheckInTime: text("notify_check_in_time").notNull().default("21:00"),
  notifyBills: boolean("notify_bills").notNull().default(true),
  notifyBillsDaysBefore: integer("notify_bills_days_before")
    .notNull()
    .default(3),
  notifyCardDue: boolean("notify_card_due").notNull().default(true),
  notifyWeeklyRecap: boolean("notify_weekly_recap").notNull().default(true),
  notifyWeeklyRecapTime: text("notify_weekly_recap_time")
    .notNull()
    .default("18:00"),
  lastTestNotificationAt: timestamp("last_test_notification_at", {
    withTimezone: true,
  }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const financialAccount = pgTable(
  "financial_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type", {
      enum: ["cash", "debit", "credit", "wallet"],
    }).notNull(),
    currency: text("currency").notNull(),
    openingBalanceMinor: bigint("opening_balance_minor", { mode: "number" })
      .notNull()
      .default(0),
    includeInSpendable: boolean("include_in_spendable")
      .notNull()
      .default(false),
    customRateToHome: text("custom_rate_to_home"),
    archived: boolean("archived").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    creditBillingMode: text("credit_billing_mode", {
      enum: ["statement", "per_purchase"],
    }),
    creditLimitMinor: bigint("credit_limit_minor", { mode: "number" }),
    creditDueDay: integer("credit_due_day"),
    creditDueAfterDays: integer("credit_due_after_days"),
    certificateAmountMinor: bigint("certificate_amount_minor", {
      mode: "number",
    }),
    certificatePercentage: text("certificate_percentage"),
    certificateEndDate: date("certificate_end_date", { mode: "string" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("financial_accounts_user_id_idx").on(table.userId)],
);

export const category = pgTable(
  "categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["expense", "income"] }).notNull(),
    icon: text("icon").notNull().default("tag"),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("categories_user_id_idx").on(table.userId),
    uniqueIndex("categories_user_kind_name_uidx").on(
      table.userId,
      table.kind,
      table.name,
    ),
  ],
);

export const recurringItem = pgTable(
  "recurring_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["bill", "subscription", "income"],
    }).notNull(),
    name: text("name").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    isVariable: boolean("is_variable").notNull().default(false),
    intervalUnit: text("interval_unit", {
      enum: ["month", "year"],
    })
      .notNull()
      .default("month"),
    intervalCount: integer("interval_count").notNull().default(1),
    anchorDay: integer("anchor_day").notNull(),
    nextDueDate: date("next_due_date", { mode: "string" }).notNull(),
    defaultAccountId: uuid("default_account_id").references(
      () => financialAccount.id,
      { onDelete: "set null" },
    ),
    categoryId: uuid("category_id").references(() => category.id, {
      onDelete: "restrict",
    }),
    active: boolean("active").notNull().default(true),
    startsPeriod: boolean("starts_period").notNull().default(false),
    lastPaidDate: date("last_paid_date", { mode: "string" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("recurring_items_user_active_due_idx").on(
      table.userId,
      table.active,
      table.nextDueDate,
    ),
    uniqueIndex("recurring_items_user_salary_uidx")
      .on(table.userId)
      .where(sql`${table.startsPeriod} = true AND ${table.active} = true`),
  ],
);

export const transaction = pgTable(
  "transactions",
  {
    id: uuid("id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => financialAccount.id, { onDelete: "restrict" }),
    type: text("type", {
      enum: ["expense", "income", "transfer", "adjustment"],
    }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    categoryId: uuid("category_id").references(() => category.id, {
      onDelete: "restrict",
    }),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    note: text("note"),
    destinationAccountId: uuid("destination_account_id").references(
      () => financialAccount.id,
      { onDelete: "restrict" },
    ),
    destinationAmountMinor: bigint("destination_amount_minor", {
      mode: "number",
    }),
    exchangeRate: text("exchange_rate"),
    originalAmountMinor: bigint("original_amount_minor", { mode: "number" }),
    originalCurrency: text("original_currency"),
    recurringItemId: uuid("recurring_item_id").references(
      () => recurringItem.id,
      { onDelete: "set null" },
    ),
    recurringOccurrenceDate: date("recurring_occurrence_date", {
      mode: "string",
    }),
    catchUpId: uuid("catch_up_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    index("transactions_user_occurred_idx").on(
      table.userId,
      table.occurredAt,
      table.id,
    ),
    index("transactions_user_occurred_on_idx").on(
      table.userId,
      table.occurredOn,
      table.occurredAt,
      table.id,
    ),
    index("transactions_user_account_idx").on(table.userId, table.accountId),
    index("transactions_user_dest_account_idx").on(
      table.userId,
      table.destinationAccountId,
    ),
    index("transactions_user_category_idx").on(table.userId, table.categoryId),
    uniqueIndex("transactions_user_recurring_occurrence_uidx")
      .on(table.userId, table.recurringItemId, table.recurringOccurrenceDate)
      .where(
        sql`${table.recurringItemId} IS NOT NULL AND ${table.deletedAt} IS NULL`,
      ),
    index("transactions_user_catch_up_idx").on(table.userId, table.catchUpId),
  ],
);

export const period = pgTable(
  "periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    startDate: date("start_date", { mode: "string" }).notNull(),
    salaryTransactionId: uuid("salary_transaction_id"),
    spendableBeforeMinor: bigint("spendable_before_minor", {
      mode: "number",
    }),
    salaryAmountHomeMinor: bigint("salary_amount_home_minor", {
      mode: "number",
    })
      .notNull()
      .default(0),
    billsReservedMinor: bigint("bills_reserved_minor", { mode: "number" })
      .notNull()
      .default(0),
    creditOwedMinor: bigint("credit_owed_minor", { mode: "number" })
      .notNull()
      .default(0),
    setAsidesMinor: bigint("set_asides_minor", { mode: "number" })
      .notNull()
      .default(0),
    savingMinor: bigint("saving_minor", { mode: "number" })
      .notNull()
      .default(0),
    sweptMinor: bigint("swept_minor", { mode: "number" })
      .notNull()
      .default(0),
    safeToSpendAfterMinor: bigint("safe_to_spend_after_minor", {
      mode: "number",
    })
      .notNull()
      .default(0),
    safeToSpendAfterIncomplete: boolean("safe_to_spend_after_incomplete")
      .notNull()
      .default(false),
    sweepSkippedIncomplete: boolean("sweep_skipped_incomplete")
      .notNull()
      .default(false),
    missingRatePairs: text("missing_rate_pairs")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("periods_user_start_idx").on(
      table.userId,
      table.startDate,
      table.createdAt,
    ),
    uniqueIndex("periods_user_start_date_uidx").on(
      table.userId,
      table.startDate,
    ),
    uniqueIndex("periods_user_salary_tx_uidx")
      .on(table.userId, table.salaryTransactionId)
      .where(sql`${table.salaryTransactionId} IS NOT NULL`),
  ],
);

export const potEntry = pgTable(
  "pot_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["floor", "sweep", "manual", "withdraw", "invest"],
    }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    periodId: uuid("period_id").references(() => period.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("pot_entries_user_date_idx").on(
      table.userId,
      table.occurredOn,
      table.createdAt,
    ),
    index("pot_entries_user_period_idx").on(table.userId, table.periodId),
  ],
);

export const goal = pgTable("goals", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  targetAmountMinor: bigint("target_amount_minor", {
    mode: "number",
  }).notNull(),
  targetDate: date("target_date", { mode: "string" }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const catchUp = pgTable(
  "catch_ups",
  {
    id: uuid("id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })],
);

export const exchangeRate = pgTable(
  "exchange_rates",
  {
    date: date("date", { mode: "string" }).notNull(),
    baseCurrency: text("base_currency").notNull(),
    quoteCurrency: text("quote_currency").notNull(),
    rate: text("rate").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.date, table.baseCurrency, table.quoteCurrency],
    }),
  ],
);

export const pushSubscription = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgentLabel: text("user_agent_label").notNull().default("Browser"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    failureCount: integer("failure_count").notNull().default(0),
  },
  (table) => [index("push_subscriptions_user_id_idx").on(table.userId)],
);

export const notificationSentLog = pgTable(
  "notification_sent_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: [
        "check_in",
        "bill",
        "subscription",
        "income",
        "card_due",
        "certificate_expiry",
        "weekly_recap",
      ],
    }).notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status", {
      enum: ["claimed", "sent", "failed", "skipped_late"],
    })
      .notNull()
      .default("claimed"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("notification_sent_log_user_kind_key_uidx").on(
      table.userId,
      table.kind,
      table.dedupeKey,
    ),
    index("notification_sent_log_created_at_idx").on(table.createdAt),
  ],
);

export const dailyCheckIn = pgTable(
  "daily_check_ins",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.occurredOn] })],
);

export type UserSettingsRow = typeof userSettings.$inferSelect;
export type FinancialAccountRow = typeof financialAccount.$inferSelect;
export type CategoryRow = typeof category.$inferSelect;
export type RecurringItemRow = typeof recurringItem.$inferSelect;
export type TransactionRow = typeof transaction.$inferSelect;
export type ExchangeRateRow = typeof exchangeRate.$inferSelect;
export type PeriodRow = typeof period.$inferSelect;
export type PotEntryRow = typeof potEntry.$inferSelect;
export type GoalRow = typeof goal.$inferSelect;
export type CatchUpRow = typeof catchUp.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscription.$inferSelect;
export type NotificationSentLogRow = typeof notificationSentLog.$inferSelect;
export type DailyCheckInRow = typeof dailyCheckIn.$inferSelect;
