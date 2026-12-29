CREATE TABLE "owners" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"agent_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "owner_id" integer;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contract_start" date;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contract_end" date;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contract_exclusive" boolean;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "contract_doc" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "deed_block" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "deed_parcel" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "deed_unit" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "property_no" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "deed_status" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "eids_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "eids_date" date;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "min_price" integer;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "commission_rate" double precision;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "key_holder" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "tenant_occupied" boolean;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "showing_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "option_until" date;--> statement-breakpoint
ALTER TABLE "owners" ADD CONSTRAINT "owners_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owners_agent_idx" ON "owners" USING btree ("agent_id");--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listings_owner_idx" ON "listings" USING btree ("owner_id");