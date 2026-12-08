-- Case-insensitive e-mail; gen_random_uuid() is built into PostgreSQL 13+.
CREATE EXTENSION IF NOT EXISTS citext;
--> statement-breakpoint
CREATE TABLE users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email         citext NOT NULL UNIQUE CHECK (length(email) <= 254),
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    -- Null once an account signs in only with Google (SOL-6).
    password_hash text,
    onboarded_at  timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of the cookie value is stored.
CREATE TABLE sessions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash   bytea NOT NULL UNIQUE,
    expires_at   timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_idx ON sessions (user_id);
--> statement-breakpoint
-- One row per user, created at sign-up. Tier defaults are the owner's spreadsheet (D9).
CREATE TABLE settings (
    user_id          uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    opening_balance  numeric(12, 2) NOT NULL DEFAULT 0,
    opening_date     date NOT NULL DEFAULT current_date,
    tier_red         numeric(12, 2) NOT NULL DEFAULT -500,
    tier_zero        numeric(12, 2) NOT NULL DEFAULT 0,
    tier_yellow      numeric(12, 2) NOT NULL DEFAULT 1000,
    tier_green       numeric(12, 2) NOT NULL DEFAULT 2000,
    savings_goal_pct smallint CHECK (savings_goal_pct BETWEEN 0 AND 100),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT settings_tiers_increasing
        CHECK (tier_red < tier_zero AND tier_zero < tier_yellow AND tier_yellow < tier_green)
);
--> statement-breakpoint
CREATE TABLE categories (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
    kind        text NOT NULL CHECK (kind IN ('income', 'bill', 'daily')),
    icon        text NOT NULL CHECK (length(icon) BETWEEN 1 AND 50),
    color       text NOT NULL CHECK (color ~ '^cat-([1-9]|1[0-2])$'),
    archived_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    -- Target of (user_id, category_id) foreign keys: a row never points at another user's category.
    UNIQUE (user_id, id)
);

CREATE UNIQUE INDEX categories_active_name_idx
    ON categories (user_id, kind, lower(name)) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE TABLE recurring_bills (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category_id uuid NOT NULL,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    amount      numeric(12, 2) NOT NULL CHECK (amount > 0),
    -- 29..31 clamps to the last day of a shorter month.
    due_day     smallint NOT NULL CHECK (due_day BETWEEN 1 AND 31),
    active      boolean NOT NULL DEFAULT true,
    archived_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id, category_id) REFERENCES categories (user_id, id)
);

CREATE INDEX recurring_bills_user_idx ON recurring_bills (user_id);
--> statement-breakpoint
-- The only ledger (D8). `kind` is copied from the category at insert for fast sums.
CREATE TABLE transactions (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    date              date NOT NULL,
    amount            numeric(12, 2) NOT NULL CHECK (amount > 0),
    kind              text NOT NULL CHECK (kind IN ('income', 'bill', 'daily')),
    category_id       uuid NOT NULL,
    note              text CHECK (length(note) <= 500),
    recurring_bill_id uuid,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, category_id) REFERENCES categories (user_id, id),
    FOREIGN KEY (user_id, recurring_bill_id) REFERENCES recurring_bills (user_id, id)
);

CREATE INDEX transactions_user_date_idx ON transactions (user_id, date);
CREATE INDEX transactions_recurring_bill_idx ON transactions (recurring_bill_id)
    WHERE recurring_bill_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE savings (
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    year       smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
    month      smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
    amount     numeric(12, 2) NOT NULL CHECK (amount >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, year, month)
);
--> statement-breakpoint
-- A recurring bill is paid at most once a month (D10, SOL-4 rule 4). `date::timestamp` keeps
-- date_trunc immutable, which an index expression needs.
CREATE UNIQUE INDEX transactions_bill_month_idx
    ON transactions (recurring_bill_id, date_trunc('month', date::timestamp))
    WHERE recurring_bill_id IS NOT NULL;

DROP INDEX transactions_recurring_bill_idx;
--> statement-breakpoint
-- A goal of 0% is no goal (SOL-5 rule 7): it reads as null and the range starts at 1.
UPDATE settings SET savings_goal_pct = NULL WHERE savings_goal_pct = 0;

ALTER TABLE settings
    DROP CONSTRAINT settings_savings_goal_pct_check,
    ADD CONSTRAINT settings_savings_goal_pct_check CHECK (savings_goal_pct BETWEEN 1 AND 100);
--> statement-breakpoint
-- A parsed workbook waiting for the user's confirmation (SOL-7).
CREATE TABLE import_previews (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
    payload    jsonb NOT NULL
);

CREATE INDEX import_previews_user_idx ON import_previews (user_id);

-- Rows written by an import; a later import of the same year replaces them.
ALTER TABLE transactions
    ADD COLUMN import_batch_id uuid,
    ADD COLUMN import_year     smallint;

ALTER TABLE savings
    ADD COLUMN import_batch_id uuid,
    ADD COLUMN import_year     smallint;

CREATE INDEX transactions_import_idx ON transactions (user_id, import_year)
    WHERE import_batch_id IS NOT NULL;
--> statement-breakpoint
-- Subcategories, one level deep (SOL-14). The composite key keeps a parent within the same user.
ALTER TABLE categories
    ADD COLUMN parent_id uuid,
    ADD CONSTRAINT categories_parent_fk FOREIGN KEY (user_id, parent_id)
        REFERENCES categories (user_id, id) ON DELETE RESTRICT,
    ADD CONSTRAINT categories_parent_not_self CHECK (parent_id <> id);

CREATE INDEX categories_parent_idx ON categories (user_id, parent_id);
--> statement-breakpoint
-- The currency the user picks at onboarding (SOL-19); every amount is shown in it.
ALTER TABLE settings
    ADD COLUMN currency char(3) NOT NULL DEFAULT 'BRL'
        CHECK (currency IN ('BRL', 'USD', 'GBP', 'EUR'));
--> statement-breakpoint
-- Cofrinhos (SOL-20): `Economia` (bill) and `Resgate` (income) are each user's savings
-- categories; a cofrinho is a child of `Economia`, and a resgate points at it.
ALTER TABLE categories
    ADD COLUMN is_savings boolean NOT NULL DEFAULT false,
    ADD COLUMN target numeric(12, 2) CHECK (target > 0),
    ADD COLUMN deadline date;

CREATE UNIQUE INDEX categories_savings_idx ON categories (user_id, kind) WHERE is_savings;

ALTER TABLE transactions
    ADD COLUMN cofrinho_id uuid,
    ADD CONSTRAINT transactions_cofrinho_fk FOREIGN KEY (user_id, cofrinho_id)
        REFERENCES categories (user_id, id);

CREATE INDEX transactions_cofrinho_idx ON transactions (user_id, cofrinho_id)
    WHERE cofrinho_id IS NOT NULL;

-- An active category already named like a savings one becomes it, top-level: the name is
-- unique per user and kind, so the insert below could not add it.
UPDATE categories c SET is_savings = true, parent_id = NULL, updated_at = now()
FROM (VALUES ('economia', 'bill'), ('resgate', 'income')) AS s (name, kind)
WHERE lower(c.name) = s.name AND c.kind = s.kind AND c.archived_at IS NULL;

INSERT INTO categories (user_id, name, kind, icon, color, is_savings)
SELECT u.id, s.name, s.kind, 'piggy-bank', 'cat-11', true
FROM users u CROSS JOIN (VALUES ('Economia', 'bill'), ('Resgate', 'income')) AS s (name, kind)
WHERE NOT EXISTS (
    SELECT 1 FROM categories c WHERE c.user_id = u.id AND c.kind = s.kind AND c.is_savings);

-- Savings are entries under Economia now; the monthly amounts and the goal go (the owner
-- discarded the imported values).
DROP TABLE savings;
ALTER TABLE settings DROP COLUMN savings_goal_pct;
--> statement-breakpoint
-- Welcome tour (SOL-27): set once by `POST /api/me/tour-seen`.
ALTER TABLE users ADD COLUMN tour_seen_at timestamptz;
--> statement-breakpoint
-- Repeated entries (SOL-21, D14): rows launched together share `series_id`; no series table.
ALTER TABLE transactions ADD COLUMN series_id uuid;

CREATE INDEX transactions_series_idx ON transactions (user_id, series_id, date)
    WHERE series_id IS NOT NULL;
--> statement-breakpoint
-- Unique top-level colors per kind, subcategories wear their parent's (SOL-32, D15).
ALTER TABLE categories
    DROP CONSTRAINT categories_color_check,
    ADD CONSTRAINT categories_color_check CHECK (color ~ '^cat-([1-9]|1[0-9]|2[0-4])$');

-- The first active top-level holding a color keeps it (seeds share created_at, so the palette's
-- twelve named owners go first); each later one takes the lowest free token.
-- More than 24 in a kind leaves no token: the NOT NULL check fails the migration.
DO $$
DECLARE
    duplicate record;
BEGIN
    FOR duplicate IN
        SELECT id, user_id, kind FROM (
            SELECT id, user_id, kind, created_at, row_number() OVER (
                PARTITION BY user_id, kind, color ORDER BY created_at,
                    name NOT IN ('Mercado', 'Comida fora', 'Transporte', 'Saúde', 'Lazer', 'Aluguel',
                                 'Luz', 'Internet', 'Cartão', 'Assinaturas', 'Salário', 'Extra'),
                    id) AS rank
            FROM categories WHERE parent_id IS NULL AND archived_at IS NULL) ranked
        WHERE rank > 1
        ORDER BY user_id, kind, created_at, id
    LOOP
        UPDATE categories SET color = (
            SELECT 'cat-' || n FROM generate_series(1, 24) n
            WHERE 'cat-' || n NOT IN (
                SELECT color FROM categories
                WHERE user_id = duplicate.user_id AND kind = duplicate.kind
                  AND parent_id IS NULL AND archived_at IS NULL)
            ORDER BY n LIMIT 1)
        WHERE id = duplicate.id;
    END LOOP;
END $$;

UPDATE categories child SET color = parent.color
FROM categories parent
WHERE parent.user_id = child.user_id AND parent.id = child.parent_id
  AND child.color <> parent.color;

CREATE UNIQUE INDEX categories_top_color_idx
    ON categories (user_id, kind, color) WHERE parent_id IS NULL AND archived_at IS NULL;
--> statement-breakpoint
-- Password-reset links (SOL-37). Only the SHA-256 of the token in the link is stored.
CREATE TABLE password_resets (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX password_resets_user_idx ON password_resets (user_id);
--> statement-breakpoint
-- SOL-55 (D17): the São Paulo day a bill starts owing; registration, or its last resume (D13).
ALTER TABLE recurring_bills ADD COLUMN active_since date;

UPDATE recurring_bills SET active_since = (created_at AT TIME ZONE 'America/Sao_Paulo')::date;

ALTER TABLE recurring_bills
    ALTER COLUMN active_since SET NOT NULL,
    ALTER COLUMN active_since SET DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date;
--> statement-breakpoint
-- The spreadsheet importer is gone (SOL-59); imported entries stay as ordinary entries.
DROP TABLE import_previews;
DROP INDEX transactions_import_idx;
ALTER TABLE transactions
    DROP COLUMN import_batch_id,
    DROP COLUMN import_year;
--> statement-breakpoint
-- D28: a card is a recurring bill with a closing day and no amount; a Diário entry may sit on one.
-- Forward-only; the revert lives in docs/specs/2026-11-12-categories-and-cards.md §4.
ALTER TABLE recurring_bills
    ADD COLUMN closing_day smallint CHECK (closing_day BETWEEN 1 AND 31),
    ALTER COLUMN amount DROP NOT NULL,
    ADD CONSTRAINT recurring_bills_card_amount CHECK ((closing_day IS NULL) = (amount IS NOT NULL));

ALTER TABLE transactions
    ADD COLUMN card_id uuid,
    ADD CONSTRAINT transactions_card_fk FOREIGN KEY (user_id, card_id)
        REFERENCES recurring_bills (user_id, id),
    ADD CONSTRAINT transactions_card_daily CHECK (card_id IS NULL OR kind = 'daily');

CREATE INDEX transactions_card_idx ON transactions (user_id, card_id, date)
    WHERE card_id IS NOT NULL;
--> statement-breakpoint
-- SOL-93 (D32): the step of a repeated run, on every member; null outside a series.
ALTER TABLE transactions ADD COLUMN series_every text
    CHECK (series_every IN ('month', 'week', 'year'));
UPDATE transactions SET series_every = 'month' WHERE series_id IS NOT NULL;
ALTER TABLE transactions ADD CONSTRAINT transactions_series_every_ck
    CHECK ((series_id IS NULL) = (series_every IS NULL));
--> statement-breakpoint
-- SOL-94: a cofrinho's description (P4) and the yearly savings target (P5).
ALTER TABLE categories ADD COLUMN note text CHECK (char_length(note) BETWEEN 1 AND 140);
ALTER TABLE settings ADD COLUMN savings_target_pct numeric(5, 2)
    CHECK (savings_target_pct > 0 AND savings_target_pct <= 100);
--> statement-breakpoint
-- SOL-94 (P6): one free note per month and user.
CREATE TABLE month_notes (
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    month      date NOT NULL CHECK (extract(day FROM month) = 1),
    note       text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 140),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, month)
);
--> statement-breakpoint
-- SOL-95 (P9): the user's pinned order of top-level categories for the chip rows.
ALTER TABLE categories ADD COLUMN pin_rank smallint CHECK (pin_rank BETWEEN 1 AND 24);
CREATE UNIQUE INDEX categories_pin_rank_idx ON categories (user_id, pin_rank)
    WHERE pin_rank IS NOT NULL;
--> statement-breakpoint
-- SOL-96 (P11): verified e-mail. Only the SHA-256 of the token in the link is stored.
ALTER TABLE users ADD COLUMN email_verified_at timestamptz;

CREATE TABLE email_verifications (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX email_verifications_user_idx ON email_verifications (user_id);
--> statement-breakpoint
-- SOL-118 (D35): a bill owes up to `last_month` (a month's first day); null owes with no end.
-- `installments` makes it parcelado: month m holds parcela installments - months(m -> last_month).
-- Forward-only; the revert lives in docs/specs/cards/SOL-118.md.
ALTER TABLE recurring_bills
    ADD COLUMN last_month date CHECK (last_month = date_trunc('month', last_month)::date),
    ADD COLUMN installments smallint CHECK (installments BETWEEN 2 AND 60),
    ADD CONSTRAINT recurring_bills_installments_end CHECK (installments IS NULL OR last_month IS NOT NULL),
    ADD CONSTRAINT recurring_bills_card_no_end
        CHECK (closing_day IS NULL OR (last_month IS NULL AND installments IS NULL));

-- A paused bill owed nothing; it now ends at its last paid month, or before it started owing.
UPDATE recurring_bills b
SET last_month = GREATEST(
        (date_trunc('month', b.active_since) - interval '1 month')::date,
        (SELECT max(date_trunc('month', t.date))::date FROM transactions t
          WHERE t.user_id = b.user_id AND t.recurring_bill_id = b.id))
WHERE NOT b.active;

ALTER TABLE recurring_bills DROP COLUMN active;
--> statement-breakpoint
-- SOL-118 (D36): an open series keeps growing on read; `series_offset` counts parcelas paid
-- before the first written member. Both live on every member, like series_every (D32).
ALTER TABLE transactions
    ADD COLUMN series_open boolean NOT NULL DEFAULT false,
    ADD COLUMN series_offset smallint NOT NULL DEFAULT 0 CHECK (series_offset BETWEEN 0 AND 59),
    ADD CONSTRAINT transactions_series_open_ck CHECK (NOT series_open OR series_id IS NOT NULL),
    ADD CONSTRAINT transactions_series_offset_ck CHECK (series_offset = 0 OR series_id IS NOT NULL);

CREATE INDEX transactions_open_series_idx ON transactions (user_id, series_id, date)
    WHERE series_open;
--> statement-breakpoint
-- SOL-132 (D39): a browser that signed in before skips the per-e-mail sign-in ceiling. Only the
-- SHA-256 of the token in the device cookie is stored; at most 20 per user, oldest dropped.
CREATE TABLE trusted_devices (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX trusted_devices_user_idx ON trusted_devices (user_id, created_at);
--> statement-breakpoint
-- SOL-140 (D43): the account's card group; a card created without a category lands in it.
ALTER TABLE categories ADD COLUMN is_card_group boolean NOT NULL DEFAULT false;

UPDATE categories SET is_card_group = true
WHERE parent_id IS NULL AND kind = 'bill' AND archived_at IS NULL AND lower(name) = lower('Cartão');

CREATE UNIQUE INDEX categories_card_group_idx
    ON categories (user_id) WHERE is_card_group AND archived_at IS NULL;
--> statement-breakpoint
-- SOL-152 (D44): a conta fixa whose amount is an estimate that changes every month; never a card.
-- Forward-only; the revert lives in docs/specs/cards/SOL-152.md §3.7.
ALTER TABLE recurring_bills
    ADD COLUMN variable boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT recurring_bills_card_not_variable CHECK (closing_day IS NULL OR NOT variable);
--> statement-breakpoint
-- SOL-164 (D49): the opt-in Diário previsto. Forward-only; the revert is in docs/specs/cards/SOL-164.md.
ALTER TABLE settings
    ADD COLUMN daily_estimate numeric(12, 2) CHECK (daily_estimate BETWEEN 0.01 AND 10000.00),
    ADD COLUMN daily_estimate_on boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT settings_daily_estimate_on_has_value
        CHECK (NOT daily_estimate_on OR daily_estimate IS NOT NULL);
--> statement-breakpoint
-- SOL-186 (D55): the last São Paulo day whose due occurrences were auto-paid; starts the day before.
ALTER TABLE recurring_bills
    ADD COLUMN auto_paid_through date NOT NULL
        DEFAULT ((now() AT TIME ZONE 'America/Sao_Paulo')::date - 1);
--> statement-breakpoint
-- SOL-173 (D56): one month of a conta fixa or parcelada set apart: its own amount, or skipped.
CREATE TABLE bill_months (
    user_id    uuid NOT NULL,
    bill_id    uuid NOT NULL,
    month      date NOT NULL CHECK (extract(day FROM month) = 1),
    amount     numeric(12, 2) CHECK (amount > 0),
    skipped    boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, bill_id, month),
    FOREIGN KEY (user_id, bill_id) REFERENCES recurring_bills (user_id, id) ON DELETE CASCADE,
    CHECK (skipped OR amount IS NOT NULL)
);
--> statement-breakpoint
-- SOL-190 (D57): an archived cofrinho whose deposits and resgates net to zero loses them; a non-zero
-- one, or one holding a payment of an unarchived conta fixa, stays for review.
DELETE FROM transactions t
USING categories c
JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
WHERE c.kind = 'bill' AND c.archived_at IS NOT NULL AND p.is_savings
  AND t.user_id = c.user_id AND (t.category_id = c.id OR t.cofrinho_id = c.id)
  AND (SELECT COALESCE(SUM(CASE WHEN m.category_id = c.id THEN m.amount ELSE -m.amount END), 0)
       FROM transactions m
       WHERE m.user_id = c.user_id AND (m.category_id = c.id OR m.cofrinho_id = c.id)) = 0
  AND NOT EXISTS (SELECT 1 FROM transactions m
                  JOIN recurring_bills b ON b.user_id = m.user_id AND b.id = m.recurring_bill_id
                  WHERE m.user_id = c.user_id AND (m.category_id = c.id OR m.cofrinho_id = c.id)
                    AND b.archived_at IS NULL);
--> statement-breakpoint
-- Allows a daily step (D32): entries that repeat each day, for pay-by-the-day work (pedreiros,
-- diaristas and the like).
ALTER TABLE transactions DROP CONSTRAINT transactions_series_every_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_series_every_check
    CHECK (series_every IN ('month', 'week', 'year', 'day'));
