CREATE TABLE "research_results" (
	"month" date PRIMARY KEY NOT NULL,
	"audience" text NOT NULL,
	"categories" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_results_month_check" CHECK (EXTRACT(day FROM month) = 1),
	CONSTRAINT "research_results_audience_check" CHECK (audience IN ('public', 'customer-base'))
);
