DROP INDEX "transactions_bill_month_idx";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "bill_month" date;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_paid_month_idx" ON "transactions" USING btree (recurring_bill_id,(COALESCE(bill_month, date_trunc('month', date::timestamp)::date))) WHERE (recurring_bill_id IS NOT NULL);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_bill_month_check" CHECK (bill_month IS NULL OR (recurring_bill_id IS NOT NULL AND EXTRACT(day FROM bill_month) = 1));