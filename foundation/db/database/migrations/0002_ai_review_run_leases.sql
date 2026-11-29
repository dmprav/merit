CREATE TABLE "ai_review_run_leases" (
	"organization_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"user_id" text NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"admission_id" uuid NOT NULL,
	CONSTRAINT "ai_review_run_leases_organization_id_run_id_pk" PRIMARY KEY("organization_id","run_id")
);
--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_admission_id_provider_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."provider_admissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_organization_id_case_id_application_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."application_cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_case_idx" ON "ai_review_run_leases" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_user_idx" ON "ai_review_run_leases" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_admission_idx" ON "ai_review_run_leases" USING btree ("admission_id");
--> statement-breakpoint
-- The same program-manager predicate as ai_reviews. A reviewer member cannot read or write a lease.
ALTER TABLE ai_review_run_leases ENABLE ROW LEVEL SECURITY;
CREATE POLICY manager_read ON ai_review_run_leases FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
  AND organization_id IN (
    SELECT m.organization_id FROM memberships m
    WHERE m.user_id = (SELECT merit_scope()->>'userId') AND m.role = 'program_manager'
  )
);
CREATE POLICY manager_write ON ai_review_run_leases FOR ALL USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
  AND organization_id IN (
    SELECT m.organization_id FROM memberships m
    WHERE m.user_id = (SELECT merit_scope()->>'userId') AND m.role = 'program_manager'
  )
);