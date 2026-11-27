CREATE TABLE "buyer_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"state" jsonb NOT NULL,
	CONSTRAINT "buyer_preferences_state_object" CHECK (jsonb_typeof("buyer_preferences"."state") = 'object')
);
--> statement-breakpoint
ALTER TABLE "buyer_preferences" ADD CONSTRAINT "buyer_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;