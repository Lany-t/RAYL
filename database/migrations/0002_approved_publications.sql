ALTER TABLE "publications" DROP CONSTRAINT "publications_own_revision_fk";
--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "revision_status" "listing_revision_status" DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "listing_revisions" ADD CONSTRAINT "listing_revisions_listing_id_status_unique" UNIQUE("listing_id","id","status");--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_own_revision_fk" FOREIGN KEY ("listing_id","revision_id","revision_status") REFERENCES "public"."listing_revisions"("listing_id","id","status") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_revision_approval_required" CHECK ("publications"."revision_status" = 'approved');
