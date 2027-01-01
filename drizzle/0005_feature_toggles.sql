CREATE TABLE "feature_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"feature" text NOT NULL,
	"state" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "feature_changes_state_check" CHECK (state IN ('off', 'only-me', 'everyone'))
);
--> statement-breakpoint
CREATE TABLE "owner_account" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"account_id" uuid NOT NULL,
	CONSTRAINT "owner_account_singleton_check" CHECK (singleton)
);
