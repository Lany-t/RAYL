CREATE TABLE "wishlist_votes" (
	"wishlist_id" uuid NOT NULL,
	"voter_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	CONSTRAINT "wishlist_votes_wishlist_id_voter_id_pk" PRIMARY KEY("wishlist_id","voter_id")
);
--> statement-breakpoint
ALTER TABLE "wishlist_votes" ADD CONSTRAINT "wishlist_votes_voter_id_users_id_fk" FOREIGN KEY ("voter_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_votes" ADD CONSTRAINT "wishlist_votes_item_fk" FOREIGN KEY ("wishlist_id","listing_id") REFERENCES "public"."wishlist_items"("wishlist_id","listing_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wishlist_votes_items" ON "wishlist_votes" USING btree ("wishlist_id","listing_id");