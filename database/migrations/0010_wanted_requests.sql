CREATE TYPE "public"."wanted_status" AS ENUM('pending', 'open', 'rejected', 'closed');--> statement-breakpoint
CREATE TABLE "wanted_offers" (
	"request_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wanted_offers_request_id_listing_id_pk" PRIMARY KEY("request_id","listing_id")
);
--> statement-breakpoint
CREATE TABLE "wanted_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buyer_id" uuid NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"brand" text,
	"size" text,
	"description" text,
	"budget_kopecks" bigint,
	"status" "wanted_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "wanted_requests_title_length" CHECK (char_length("wanted_requests"."title") BETWEEN 1 AND 120),
	CONSTRAINT "wanted_requests_budget" CHECK ("wanted_requests"."budget_kopecks" BETWEEN 1 AND 100000000000),
	CONSTRAINT "wanted_requests_category" CHECK ("wanted_requests"."category" IN ('clothing', 'shoes', 'accessories')),
	CONSTRAINT "wanted_requests_opened_at" CHECK ("wanted_requests"."status" <> 'open' OR "wanted_requests"."opened_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "wanted_offers" ADD CONSTRAINT "wanted_offers_request_id_wanted_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."wanted_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wanted_offers" ADD CONSTRAINT "wanted_offers_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wanted_requests" ADD CONSTRAINT "wanted_requests_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wanted_offers_listing" ON "wanted_offers" USING btree ("listing_id");--> statement-breakpoint
CREATE INDEX "wanted_requests_board" ON "wanted_requests" USING btree ("status","opened_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "wanted_requests_owner" ON "wanted_requests" USING btree ("buyer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "wanted_requests_queue" ON "wanted_requests" USING btree ("created_at","id") WHERE "wanted_requests"."status" = 'pending';