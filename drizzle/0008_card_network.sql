ALTER TABLE "recurring_bills" ADD COLUMN "network" text;--> statement-breakpoint
ALTER TABLE "recurring_bills" ADD CONSTRAINT "recurring_bills_network_check" CHECK (network IN ('visa', 'mastercard', 'elo', 'amex', 'hipercard'));--> statement-breakpoint
ALTER TABLE "recurring_bills" ADD CONSTRAINT "recurring_bills_network_card" CHECK ((network IS NULL) OR (closing_day IS NOT NULL));