import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  char,
  check,
  customType,
  date,
  foreignKey,
  index,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const citext = customType<{ data: string }>({ dataType: () => "citext" });
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const recurringBills = pgTable(
  "recurring_bills",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    categoryId: uuid("category_id").notNull(),
    name: text().notNull(),
    amount: numeric({ mode: "string", precision: 12, scale: 2 }),
    dueDay: smallint("due_day").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    activeSince: date("active_since").default(sql`((now() AT TIME ZONE 'America/Sao_Paulo'`).notNull(),
    closingDay: smallint("closing_day"),
    creditLimit: numeric("credit_limit", { mode: "string", precision: 12, scale: 2 }),
    network: text({ enum: ["visa", "mastercard", "elo", "amex", "hipercard"] }),
    lastMonth: date("last_month"),
    installments: smallint(),
    variable: boolean().default(false).notNull(),
    autoPaidThrough: date("auto_paid_through")
      .default(sql`(((now() AT TIME ZONE 'America/Sao_Paulo'::text))::date - 1)`)
      .notNull(),
  },
  (table) => [
    index("recurring_bills_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "recurring_bills_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId, table.categoryId],
      foreignColumns: [categories.id, categories.userId],
      name: "recurring_bills_user_id_category_id_fkey",
    }),
    unique("recurring_bills_user_id_id_key").on(table.id, table.userId),
    check("recurring_bills_name_check", sql`(length(name) >= 1) AND (length(name) <= 100)`),
    check("recurring_bills_amount_check", sql`amount > (0)::numeric`),
    check("recurring_bills_due_day_check", sql`(due_day >= 1) AND (due_day <= 31)`),
    check("recurring_bills_closing_day_check", sql`(closing_day >= 1) AND (closing_day <= 31)`),
    check(
      "recurring_bills_credit_limit_check",
      sql`(credit_limit IS NULL) OR ((credit_limit > (0)::numeric) AND (closing_day IS NOT NULL))`,
    ),
    check("recurring_bills_network_check", sql`network IN ('visa', 'mastercard', 'elo', 'amex', 'hipercard')`),
    check("recurring_bills_network_card", sql`(network IS NULL) OR (closing_day IS NOT NULL)`),
    check("recurring_bills_card_amount", sql`(closing_day IS NULL) = (amount IS NOT NULL)`),
    check(
      "recurring_bills_last_month_check",
      sql`last_month = (date_trunc('month'::text, (last_month)::timestamp with time zone))::date`,
    ),
    check("recurring_bills_installments_check", sql`(installments >= 2) AND (installments <= 60)`),
    check("recurring_bills_installments_end", sql`(installments IS NULL) OR (last_month IS NOT NULL)`),
    check(
      "recurring_bills_card_no_end",
      sql`(closing_day IS NULL) OR ((last_month IS NULL) AND (installments IS NULL))`,
    ),
    check("recurring_bills_card_not_variable", sql`(closing_day IS NULL) OR (NOT variable)`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    index("sessions_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "sessions_user_id_fkey",
    }).onDelete("cascade"),
    unique("sessions_token_hash_key").on(table.tokenHash),
  ],
);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    date: date().notNull(),
    amount: numeric({ mode: "string", precision: 12, scale: 2 }).notNull(),
    kind: text().notNull(),
    categoryId: uuid("category_id").notNull(),
    note: text(),
    recurringBillId: uuid("recurring_bill_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    cofrinhoId: uuid("cofrinho_id"),
    seriesId: uuid("series_id"),
    cardId: uuid("card_id"),
    seriesEvery: text("series_every"),
    seriesOpen: boolean("series_open").default(false).notNull(),
    seriesOffset: smallint("series_offset").default(0).notNull(),
    billMonth: date("bill_month"),
    seriesGrownThrough: date("series_grown_through"),
  },
  (table) => [
    uniqueIndex("transactions_paid_month_idx")
      .using("btree", sql`recurring_bill_id`, sql`(COALESCE(bill_month, date_trunc('month', date::timestamp)::date))`)
      .where(sql`(recurring_bill_id IS NOT NULL)`),
    index("transactions_card_idx")
      .using(
        "btree",
        table.userId.asc().nullsLast().op("uuid_ops"),
        table.cardId.asc().nullsLast().op("uuid_ops"),
        table.date.asc().nullsLast().op("date_ops"),
      )
      .where(sql`(card_id IS NOT NULL)`),
    index("transactions_cofrinho_idx")
      .using("btree", table.userId.asc().nullsLast().op("uuid_ops"), table.cofrinhoId.asc().nullsLast().op("uuid_ops"))
      .where(sql`(cofrinho_id IS NOT NULL)`),
    index("transactions_open_series_idx")
      .using(
        "btree",
        table.userId.asc().nullsLast().op("uuid_ops"),
        table.seriesId.asc().nullsLast().op("date_ops"),
        table.date.asc().nullsLast().op("date_ops"),
      )
      .where(sql`series_open`),
    index("transactions_series_idx")
      .using(
        "btree",
        table.userId.asc().nullsLast().op("uuid_ops"),
        table.seriesId.asc().nullsLast().op("uuid_ops"),
        table.date.asc().nullsLast().op("uuid_ops"),
      )
      .where(sql`(series_id IS NOT NULL)`),
    index("transactions_user_date_idx").using(
      "btree",
      table.userId.asc().nullsLast().op("uuid_ops"),
      table.date.asc().nullsLast().op("uuid_ops"),
    ),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "transactions_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId, table.categoryId],
      foreignColumns: [categories.id, categories.userId],
      name: "transactions_user_id_category_id_fkey",
    }),
    foreignKey({
      columns: [table.userId, table.recurringBillId],
      foreignColumns: [recurringBills.id, recurringBills.userId],
      name: "transactions_user_id_recurring_bill_id_fkey",
    }),
    foreignKey({
      columns: [table.userId, table.cofrinhoId],
      foreignColumns: [categories.id, categories.userId],
      name: "transactions_cofrinho_fk",
    }),
    foreignKey({
      columns: [table.userId, table.cardId],
      foreignColumns: [recurringBills.id, recurringBills.userId],
      name: "transactions_card_fk",
    }),
    check("transactions_amount_check", sql`amount > (0)::numeric`),
    check(
      "transactions_bill_month_check",
      sql`bill_month IS NULL OR (recurring_bill_id IS NOT NULL AND EXTRACT(day FROM bill_month) = 1)`,
    ),
    check("transactions_kind_check", sql`kind = ANY (ARRAY['income'::text, 'bill'::text, 'daily'::text])`),
    check("transactions_note_check", sql`length(note) <= 500`),
    check("transactions_card_daily", sql`(card_id IS NULL) OR (kind = 'daily'::text)`),
    check("transactions_series_every_ck", sql`(series_id IS NULL) = (series_every IS NULL)`),
    check("transactions_series_offset_check", sql`(series_offset >= 0) AND (series_offset <= 59)`),
    check("transactions_series_open_ck", sql`(NOT series_open) OR (series_id IS NOT NULL)`),
    check("transactions_series_offset_ck", sql`(series_offset = 0) OR (series_id IS NOT NULL)`),
    check(
      "transactions_series_every_check",
      sql`series_every = ANY (ARRAY['month'::text, 'week'::text, 'year'::text, 'day'::text])`,
    ),
  ],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    name: text().notNull(),
    kind: text().notNull(),
    icon: text().notNull(),
    color: text().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    parentId: uuid("parent_id"),
    isSavings: boolean("is_savings").default(false).notNull(),
    target: numeric({ mode: "string", precision: 12, scale: 2 }),
    deadline: date(),
    note: text(),
    pinRank: smallint("pin_rank"),
    isCardGroup: boolean("is_card_group").default(false).notNull(),
  },
  (table) => [
    uniqueIndex("categories_active_name_idx")
      .using("btree", sql`user_id`, sql`kind`, sql`lower(name)`)
      .where(sql`(archived_at IS NULL)`),
    uniqueIndex("categories_card_group_idx")
      .using("btree", table.userId.asc().nullsLast().op("uuid_ops"))
      .where(sql`(is_card_group AND (archived_at IS NULL))`),
    index("categories_parent_idx").using(
      "btree",
      table.userId.asc().nullsLast().op("uuid_ops"),
      table.parentId.asc().nullsLast().op("uuid_ops"),
    ),
    uniqueIndex("categories_pin_rank_idx")
      .using("btree", table.userId.asc().nullsLast().op("uuid_ops"), table.pinRank.asc().nullsLast().op("int2_ops"))
      .where(sql`(pin_rank IS NOT NULL)`),
    uniqueIndex("categories_savings_idx")
      .using("btree", table.userId.asc().nullsLast().op("uuid_ops"), table.kind.asc().nullsLast().op("text_ops"))
      .where(sql`is_savings`),
    uniqueIndex("categories_top_color_idx")
      .using(
        "btree",
        table.userId.asc().nullsLast().op("text_ops"),
        table.kind.asc().nullsLast().op("uuid_ops"),
        table.color.asc().nullsLast().op("uuid_ops"),
      )
      .where(sql`((parent_id IS NULL) AND (archived_at IS NULL))`),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "categories_user_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userId, table.parentId],
      foreignColumns: [table.id, table.userId],
      name: "categories_parent_fk",
    }).onDelete("restrict"),
    unique("categories_user_id_id_key").on(table.id, table.userId),
    check("categories_name_check", sql`(length(name) >= 1) AND (length(name) <= 50)`),
    check("categories_kind_check", sql`kind = ANY (ARRAY['income'::text, 'bill'::text, 'daily'::text])`),
    check("categories_icon_check", sql`(length(icon) >= 1) AND (length(icon) <= 50)`),
    check("categories_parent_not_self", sql`parent_id <> id`),
    check("categories_target_check", sql`target > (0)::numeric`),
    check("categories_color_check", sql`color ~ '^cat-([1-9]|1[0-9]|2[0-4])$'::text`),
    check("categories_note_check", sql`(char_length(note) >= 1) AND (char_length(note) <= 140)`),
    check("categories_pin_rank_check", sql`(pin_rank >= 1) AND (pin_rank <= 24)`),
  ],
);

export const users = pgTable(
  "users",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    email: citext("email").notNull(),
    name: text().notNull(),
    passwordHash: text("password_hash"),
    onboardedAt: timestamp("onboarded_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    tourSeenAt: timestamp("tour_seen_at", { withTimezone: true, mode: "string" }),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    unique("users_email_key").on(table.email),
    check("users_email_check", sql`length((email)::text) <= 254`),
    check("users_name_check", sql`(length(name) >= 1) AND (length(name) <= 100)`),
  ],
);

export const passwordResets = pgTable(
  "password_resets",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" })
      .default(sql`(now() + '01:00:00'::interval)`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    index("password_resets_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "password_resets_user_id_fkey",
    }).onDelete("cascade"),
    unique("password_resets_token_hash_key").on(table.tokenHash),
  ],
);

export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" })
      .default(sql`(now() + '24:00:00'::interval)`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    index("email_verifications_user_idx").using("btree", table.userId.asc().nullsLast().op("uuid_ops")),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "email_verifications_user_id_fkey",
    }).onDelete("cascade"),
    unique("email_verifications_token_hash_key").on(table.tokenHash),
  ],
);

export const trustedDevices = pgTable(
  "trusted_devices",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    index("trusted_devices_user_idx").using(
      "btree",
      table.userId.asc().nullsLast().op("timestamptz_ops"),
      table.createdAt.asc().nullsLast().op("timestamptz_ops"),
    ),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "trusted_devices_user_id_fkey",
    }).onDelete("cascade"),
    unique("trusted_devices_token_hash_key").on(table.tokenHash),
  ],
);

export const consentEvents = pgTable(
  "consent_events",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    userId: uuid("user_id").notNull(),
    purpose: text({ enum: ["research"] }).notNull(),
    granted: boolean().notNull(),
    policyVersion: text("policy_version").notNull(),
    /** `now()` is the transaction's start, earlier than the decision it waited for. */
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).default(sql`clock_timestamp()`).notNull(),
  },
  (table) => [
    index("consent_events_current_idx").on(table.userId, table.purpose, table.createdAt),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "consent_events_user_id_fkey",
    }).onDelete("cascade"),
    check("consent_events_purpose_check", sql`purpose = 'research'::text`),
  ],
);

export const researchResults = pgTable(
  "research_results",
  {
    month: date({ mode: "string" }).primaryKey().notNull(),
    audience: text({ enum: ["public", "customer-base"] }).notNull(),
    categories: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
  },
  () => [
    check("research_results_month_check", sql`EXTRACT(day FROM month) = 1`),
    check("research_results_audience_check", sql`audience IN ('public', 'customer-base')`),
  ],
);

export const featureChanges = pgTable(
  "feature_changes",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    feature: text().notNull(),
    state: text({ enum: ["off", "only-me", "everyone"] }).notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true, mode: "date" }).default(sql`clock_timestamp()`).notNull(),
  },
  () => [check("feature_changes_state_check", sql`state IN ('off', 'only-me', 'everyone')`)],
);

export const ownerAccount = pgTable(
  "owner_account",
  {
    singleton: boolean().default(true).primaryKey(),
    accountId: uuid("account_id").notNull(),
  },
  () => [check("owner_account_singleton_check", sql`singleton`)],
);

export const settings = pgTable(
  "settings",
  {
    userId: uuid("user_id").primaryKey().notNull(),
    openingBalance: numeric("opening_balance", { mode: "string", precision: 12, scale: 2 }).default("0").notNull(),
    openingDate: date("opening_date").default(sql`CURRENT_DATE`).notNull(),
    tierRed: numeric("tier_red", { mode: "string", precision: 12, scale: 2 }).default("-500").notNull(),
    tierZero: numeric("tier_zero", { mode: "string", precision: 12, scale: 2 }).default("0").notNull(),
    tierYellow: numeric("tier_yellow", { mode: "string", precision: 12, scale: 2 }).default("1000").notNull(),
    tierGreen: numeric("tier_green", { mode: "string", precision: 12, scale: 2 }).default("2000").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    currency: char({ length: 3 }).default("BRL").notNull(),
    savingsTargetPct: numeric("savings_target_pct", { mode: "string", precision: 5, scale: 2 }),
    dailyEstimate: numeric("daily_estimate", { mode: "string", precision: 12, scale: 2 }),
    dailyEstimateOn: boolean("daily_estimate_on").default(false).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "settings_user_id_fkey",
    }).onDelete("cascade"),
    check(
      "settings_tiers_increasing",
      sql`(tier_red < tier_zero) AND (tier_zero < tier_yellow) AND (tier_yellow < tier_green)`,
    ),
    check(
      "settings_currency_check",
      sql`currency = ANY (ARRAY['BRL'::bpchar, 'USD'::bpchar, 'GBP'::bpchar, 'EUR'::bpchar])`,
    ),
    check(
      "settings_savings_target_pct_check",
      sql`(savings_target_pct > (0)::numeric) AND (savings_target_pct <= (100)::numeric)`,
    ),
    check("settings_daily_estimate_check", sql`(daily_estimate >= 0.01) AND (daily_estimate <= 10000.00)`),
    check("settings_daily_estimate_on_has_value", sql`(NOT daily_estimate_on) OR (daily_estimate IS NOT NULL)`),
  ],
);

export const monthNotes = pgTable(
  "month_notes",
  {
    userId: uuid("user_id").notNull(),
    month: date().notNull(),
    note: text().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [users.id],
      name: "month_notes_user_id_fkey",
    }).onDelete("cascade"),
    primaryKey({ columns: [table.userId, table.month], name: "month_notes_pkey" }),
    check("month_notes_month_check", sql`EXTRACT(day FROM month) = (1)::numeric`),
    check("month_notes_note_check", sql`(char_length(note) >= 1) AND (char_length(note) <= 140)`),
  ],
);

export const billMonths = pgTable(
  "bill_months",
  {
    userId: uuid("user_id").notNull(),
    billId: uuid("bill_id").notNull(),
    month: date().notNull(),
    amount: numeric({ mode: "string", precision: 12, scale: 2 }),
    skipped: boolean().default(false).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId, table.billId],
      foreignColumns: [recurringBills.id, recurringBills.userId],
      name: "bill_months_user_id_bill_id_fkey",
    }).onDelete("cascade"),
    primaryKey({ columns: [table.userId, table.billId, table.month], name: "bill_months_pkey" }),
    check("bill_months_month_check", sql`EXTRACT(day FROM month) = (1)::numeric`),
    check("bill_months_amount_check", sql`amount > (0)::numeric`),
    check("bill_months_check", sql`skipped OR (amount IS NOT NULL)`),
  ],
);
