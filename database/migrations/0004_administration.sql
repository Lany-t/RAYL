CREATE TYPE "public"."report_outcome" AS ENUM('keep', 'withdraw');--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "publication_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "outcome" "report_outcome";--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_listing_id_unique" UNIQUE("listing_id","id");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_own_publication_fk" FOREIGN KEY ("listing_id","publication_id") REFERENCES "public"."publications"("listing_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_queue" ON "reports" USING btree (("decided_at" IS NOT NULL),"created_at","id");--> statement-breakpoint
CREATE INDEX "reports_withdrawals" ON "reports" USING btree ("publication_id") WHERE "reports"."outcome" = 'withdraw';--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_outcome_matches_decision" CHECK (
    ("reports"."outcome" IS NULL OR "reports"."decision" IS NOT NULL)
    AND ("reports"."publication_id" IS NULL OR ("reports"."decision" IS NULL) = ("reports"."outcome" IS NULL))
    AND ("reports"."outcome" IS DISTINCT FROM 'withdraw' OR "reports"."publication_id" IS NOT NULL));
