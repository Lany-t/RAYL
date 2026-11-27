CREATE TABLE "buyer_notification_deliveries" (
	"user_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "buyer_notification_deliveries_user_id_event_key_pk" PRIMARY KEY("user_id","event_key")
);
--> statement-breakpoint
CREATE TABLE "buyer_notifications" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled_since" timestamp with time zone,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "buyer_notifications_blocked_disabled" CHECK (NOT "buyer_notifications"."blocked" OR "buyer_notifications"."enabled_since" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "wishlist_items" (
	"wishlist_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_items_wishlist_id_listing_id_pk" PRIMARY KEY("wishlist_id","listing_id")
);
--> statement-breakpoint
CREATE TABLE "wishlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"share_token" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlists_share_token_unique" UNIQUE("share_token"),
	CONSTRAINT "wishlists_title_length" CHECK (char_length("wishlists"."title") BETWEEN 1 AND 60)
);
--> statement-breakpoint
ALTER TABLE "buyer_notification_deliveries" ADD CONSTRAINT "buyer_notification_deliveries_user_id_buyer_notifications_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."buyer_notifications"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buyer_notifications" ADD CONSTRAINT "buyer_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_wishlist_id_wishlists_id_fk" FOREIGN KEY ("wishlist_id") REFERENCES "public"."wishlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlists" ADD CONSTRAINT "wishlists_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "buyer_notification_deliveries_expiry" ON "buyer_notification_deliveries" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "buyer_notifications_due" ON "buyer_notifications" USING btree ("next_check_at") WHERE "buyer_notifications"."enabled_since" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "wishlist_items_listing" ON "wishlist_items" USING btree ("listing_id");--> statement-breakpoint
CREATE INDEX "wishlists_owner" ON "wishlists" USING btree ("owner_id","created_at");