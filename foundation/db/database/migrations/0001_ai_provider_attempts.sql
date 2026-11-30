CREATE TABLE "ai_provider_attempts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"feature" text NOT NULL,
	"conversation_id" text,
	"turn_number" integer,
	"run_id" uuid,
	"provider" text DEFAULT 'openai' NOT NULL,
	"requested_model" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"outcome" text,
	"elapsed_ms" integer,
	"http_status" integer,
	"request_id" text,
	"retry_after_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cached_input_tokens" integer,
	"returned_model" text,
	CONSTRAINT "ai_provider_attempts_feature_check" CHECK ("ai_provider_attempts"."feature" IN ('assistant', 'ai_review')),
	CONSTRAINT "ai_provider_attempts_provider_check" CHECK ("ai_provider_attempts"."provider" IN ('openai')),
	CONSTRAINT "ai_provider_attempts_outcome_check" CHECK ("ai_provider_attempts"."outcome" IN ('succeeded', 'http_error', 'network_error', 'timeout', 'cancelled', 'invalid_response', 'invalid_output', 'criteria_mismatch', 'unverifiable_citation', 'not_sent')),
	CONSTRAINT "ai_provider_attempts_origin_check" CHECK (("ai_provider_attempts"."feature" = 'assistant' AND "ai_provider_attempts"."conversation_id" IS NOT NULL AND "ai_provider_attempts"."turn_number" IS NOT NULL AND "ai_provider_attempts"."turn_number" > 0 AND "ai_provider_attempts"."run_id" IS NULL)
        OR ("ai_provider_attempts"."feature" = 'ai_review' AND "ai_provider_attempts"."run_id" IS NOT NULL AND "ai_provider_attempts"."conversation_id" IS NULL AND "ai_provider_attempts"."turn_number" IS NULL)),
	CONSTRAINT "ai_provider_attempts_settlement_check" CHECK (("ai_provider_attempts"."outcome" IS NULL AND "ai_provider_attempts"."completed_at" IS NULL AND "ai_provider_attempts"."elapsed_ms" IS NULL
          AND "ai_provider_attempts"."http_status" IS NULL AND "ai_provider_attempts"."request_id" IS NULL AND "ai_provider_attempts"."retry_after_ms" IS NULL
          AND "ai_provider_attempts"."input_tokens" IS NULL AND "ai_provider_attempts"."output_tokens" IS NULL AND "ai_provider_attempts"."cached_input_tokens" IS NULL AND "ai_provider_attempts"."returned_model" IS NULL)
        OR ("ai_provider_attempts"."outcome" IS NOT NULL AND "ai_provider_attempts"."completed_at" IS NOT NULL AND "ai_provider_attempts"."elapsed_ms" IS NOT NULL)),
	CONSTRAINT "ai_provider_attempts_identifier_check" CHECK ("ai_provider_attempts"."requested_model" COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$'
        AND ("ai_provider_attempts"."request_id" IS NULL OR "ai_provider_attempts"."request_id" COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$')
        AND ("ai_provider_attempts"."returned_model" IS NULL OR "ai_provider_attempts"."returned_model" COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$')),
	CONSTRAINT "ai_provider_attempts_http_status_check" CHECK ("ai_provider_attempts"."http_status" BETWEEN 100 AND 599),
	CONSTRAINT "ai_provider_attempts_retry_after_check" CHECK ("ai_provider_attempts"."retry_after_ms" BETWEEN 0 AND 86400000),
	CONSTRAINT "ai_provider_attempts_elapsed_check" CHECK ("ai_provider_attempts"."elapsed_ms" >= 0),
	CONSTRAINT "ai_provider_attempts_input_check" CHECK ("ai_provider_attempts"."input_tokens" >= 0),
	CONSTRAINT "ai_provider_attempts_output_check" CHECK ("ai_provider_attempts"."output_tokens" >= 0),
	CONSTRAINT "ai_provider_attempts_cached_check" CHECK ("ai_provider_attempts"."cached_input_tokens" >= 0),
	CONSTRAINT "ai_provider_attempts_cached_input_check" CHECK ("ai_provider_attempts"."cached_input_tokens" <= "ai_provider_attempts"."input_tokens")
);
--> statement-breakpoint
ALTER TABLE "ai_provider_attempts" ADD CONSTRAINT "ai_provider_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_provider_attempts_workspace_time_idx" ON "ai_provider_attempts" USING btree ("organization_id","started_at");
--> statement-breakpoint
ALTER TABLE ai_provider_attempts ENABLE ROW LEVEL SECURITY;
-- Each parent SELECT uses its own tenant and actor policies under the runtime role.
CREATE POLICY prepare_provider_attempt ON ai_provider_attempts FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM assistant_consents c WHERE c.organization_id = ai_provider_attempts.organization_id)
  AND (
    (feature = 'assistant' AND EXISTS (
      SELECT 1 FROM assistant_conversations c WHERE c.organization_id = ai_provider_attempts.organization_id
        AND c.id = ai_provider_attempts.conversation_id
    ))
    OR (feature = 'ai_review' AND EXISTS (
      SELECT 1 FROM ai_review_runs r WHERE r.organization_id = ai_provider_attempts.organization_id
        AND r.run_id = ai_provider_attempts.run_id AND r.user_id = (SELECT merit_scope()->>'userId')
    ))
  )
);
--> statement-breakpoint
-- A worker holds a fresh attempt UUID from the authorized claim. Its receipt remains valid
-- after access changes. Repeated settlement and late settlement after workspace deletion are no-ops.
CREATE FUNCTION public.merit_settle_ai_provider_attempt(
  org text, receipt uuid, result text, duration_ms integer, response_status integer,
  provider_request_id text, backoff_ms integer, inputs integer, outputs integer,
  cached_inputs integer, response_model text
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.ai_provider_attempts
  SET outcome = result, completed_at = clock_timestamp(), elapsed_ms = duration_ms,
    http_status = response_status, request_id = provider_request_id, retry_after_ms = backoff_ms,
    input_tokens = inputs, output_tokens = outputs, cached_input_tokens = cached_inputs,
    returned_model = response_model
  WHERE organization_id = org AND attempt_id = receipt AND outcome IS NULL;
$$;
REVOKE ALL ON FUNCTION public.merit_settle_ai_provider_attempt(text,uuid,text,integer,integer,text,integer,integer,integer,integer,text) FROM PUBLIC;
