CREATE TABLE "listing_daily_metrics" (
	"listing_id" uuid NOT NULL,
	"day" date NOT NULL,
	"views" bigint DEFAULT 0 NOT NULL,
	"outbound" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "listing_daily_metrics_listing_id_day_pk" PRIMARY KEY("listing_id","day"),
	CONSTRAINT "listing_daily_metrics_nonnegative" CHECK ("listing_daily_metrics"."views" >= 0 AND "listing_daily_metrics"."outbound" >= 0)
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "moderation_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "public_display_name" text;--> statement-breakpoint
ALTER TABLE "listing_daily_metrics" ADD CONSTRAINT "listing_daily_metrics_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_moderation_reason_length" CHECK (length("listings"."moderation_reason") BETWEEN 1 AND 1000);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_public_display_name_length" CHECK (length("users"."public_display_name") BETWEEN 1 AND 257);