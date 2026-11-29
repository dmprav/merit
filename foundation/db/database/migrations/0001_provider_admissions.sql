CREATE TABLE "provider_admissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "provider_admissions_kind_check" CHECK ("provider_admissions"."kind" IN ('assistant_step', 'ai_review')),
	CONSTRAINT "provider_admissions_finished_check" CHECK ("provider_admissions"."finished_at" IS NULL OR "provider_admissions"."finished_at" >= "provider_admissions"."started_at")
);
--> statement-breakpoint
ALTER TABLE "provider_admissions" ADD CONSTRAINT "provider_admissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_admissions" ADD CONSTRAINT "provider_admissions_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_admissions_started_idx" ON "provider_admissions" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE INDEX "provider_admissions_open_idx" ON "provider_admissions" USING btree ("organization_id") WHERE "provider_admissions"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "provider_admissions_user_idx" ON "provider_admissions" USING btree ("user_id");
--> statement-breakpoint
-- Any current member of the workspace can admit a call, including a reviewer using the assistant.
ALTER TABLE provider_admissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_read ON provider_admissions FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
  AND EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.organization_id = provider_admissions.organization_id
      AND m.user_id = (SELECT merit_scope()->>'userId')
  )
);
CREATE POLICY member_write ON provider_admissions FOR ALL USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
  AND EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.organization_id = provider_admissions.organization_id
      AND m.user_id = (SELECT merit_scope()->>'userId')
  )
);
--> statement-breakpoint
-- Row security hides another workspace's conversations, so one person could otherwise start a
-- running turn in each workspace. The count sees every workspace.
CREATE FUNCTION merit_user_running_assistant_conversations(user_id text)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*)::integer FROM public.assistant_conversations c
  WHERE c.user_id = merit_user_running_assistant_conversations.user_id
    AND c.status = 'running'
$$;
REVOKE ALL ON FUNCTION merit_user_running_assistant_conversations(text) FROM PUBLIC;
--> statement-breakpoint
-- The runtime role may insert a call and finish it, not delete the log. Pruning a day-old row
-- is the one delete, and it runs as the table owner.
CREATE FUNCTION merit_prune_provider_admissions(organization_id text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.provider_admissions
  WHERE organization_id = merit_prune_provider_admissions.organization_id
    AND started_at < statement_timestamp() - interval '24 hours'
$$;
REVOKE ALL ON FUNCTION merit_prune_provider_admissions(text) FROM PUBLIC;