CREATE TYPE "public"."publication_action" AS ENUM('published', 'withdrawn');--> statement-breakpoint
CREATE TABLE "application_media" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"visibility" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "application_media_visibility" CHECK ("application_media"."visibility" IN ('private', 'public')),
	CONSTRAINT "application_media_bytes" CHECK (octet_length("application_media"."bytes") BETWEEN 1 AND 8388608)
);
--> statement-breakpoint
ALTER TABLE "listing_status_events" DROP CONSTRAINT "listing_status_events_status_change";--> statement-breakpoint
ALTER TABLE "listing_revisions" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "listing_status_events" ADD COLUMN "publication_action" "publication_action";--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_media" ADD CONSTRAINT "application_media_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checks_expert_revisions" ON "checks" USING btree ("expert_id","revision_id");--> statement-breakpoint
CREATE INDEX "listings_owner" ON "listings" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "listing_status_events" ADD CONSTRAINT "listing_status_events_status_change" CHECK (
    CASE WHEN "listing_status_events"."publication_action" IS NULL THEN "listing_status_events"."from_status" IS DISTINCT FROM "listing_status_events"."to_status"
    ELSE "listing_status_events"."from_status" IS NOT DISTINCT FROM 'approved' AND "listing_status_events"."to_status" = 'approved'
      AND "listing_status_events"."check_id" IS NOT NULL END);--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_nonnegative_version" CHECK ("listings"."version" >= 0);
--> statement-breakpoint
UPDATE "listing_revisions" SET "updated_at" = "created_at";
--> statement-breakpoint
UPDATE "listings"
SET "working_revision_id" = latest."id"
FROM (
  SELECT DISTINCT ON ("listing_id") "listing_id", "id"
  FROM "listing_revisions"
  ORDER BY "listing_id", "revision_number" DESC
) AS latest
WHERE "listings"."id" = latest."listing_id" AND "listings"."working_revision_id" IS NULL;
