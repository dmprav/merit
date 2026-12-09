-- The final 60 bits of a v4 UUID contain only random bits (no version/variant bits).
CREATE FUNCTION merit_public_id() RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  bits bit(60) := ('x' || pg_catalog.right(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 15))::bit(60);
  alphabet constant text := '0123456789abcdefghjkmnpqrstvwxyz';
  result text := '';
BEGIN
  FOR i IN 0..11 LOOP
    result := result || pg_catalog.substr(alphabet, pg_catalog.substring(bits, i * 5 + 1, 5)::integer + 1, 1);
  END LOOP;
  RETURN result;
END $$;
--> statement-breakpoint
CREATE TABLE "application_cases" (
	"id" text PRIMARY KEY DEFAULT merit_public_id() NOT NULL,
	"organization_id" text NOT NULL,
	"round_id" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"material_version" integer NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"contact_id" uuid,
	"intake_status" text NOT NULL,
	"withdrawn_on" date,
	"withdrawal_reason" text,
	"withdrawal_recorder_user_id" text,
	"withdrawal_recorder_name" text,
	"withdrawal_recorded_at" timestamp with time zone,
	"search_title" text DEFAULT '' NOT NULL,
	"search_applicant" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"summary_author_user_id" text,
	"summary_author_name" text,
	"summary_recorded_at" timestamp with time zone,
	"attention" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "application_cases_owner_key" UNIQUE("organization_id","id"),
	CONSTRAINT "application_cases_round_position_key" UNIQUE("organization_id","round_id","position"),
	CONSTRAINT "application_cases_position_check" CHECK ("application_cases"."position" >= 0),
	CONSTRAINT "application_cases_material_version_check" CHECK ("application_cases"."material_version" > 0),
	CONSTRAINT "application_cases_revisions_check" CHECK ("application_cases"."revision" >= 0),
	CONSTRAINT "application_cases_status_check" CHECK ("application_cases"."intake_status" IN ('in_preparation', 'ready')),
	CONSTRAINT "application_cases_withdrawal_check" CHECK (("application_cases"."withdrawn_on" IS NULL AND "application_cases"."withdrawal_reason" IS NULL AND "application_cases"."withdrawal_recorder_user_id" IS NULL AND "application_cases"."withdrawal_recorder_name" IS NULL AND "application_cases"."withdrawal_recorded_at" IS NULL) OR ("application_cases"."withdrawn_on" IS NOT NULL AND "application_cases"."withdrawal_reason" IS NOT NULL AND "application_cases"."withdrawal_recorder_user_id" IS NOT NULL AND "application_cases"."withdrawal_recorder_name" IS NOT NULL AND "application_cases"."withdrawal_recorded_at" IS NOT NULL)),
	CONSTRAINT "application_cases_summary_author_check" CHECK (("application_cases"."summary_author_user_id" IS NULL AND "application_cases"."summary_author_name" IS NULL AND "application_cases"."summary_recorded_at" IS NULL) OR ("application_cases"."summary_author_user_id" IS NOT NULL AND "application_cases"."summary_author_name" IS NOT NULL AND "application_cases"."summary_recorded_at" IS NOT NULL)),
	CONSTRAINT "application_cases_round_key" UNIQUE("organization_id","round_id","id")
);
--> statement-breakpoint
CREATE TABLE "application_creation_receipts" (
	"organization_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_creation_receipts_organization_id_request_id_pk" PRIMARY KEY("organization_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "application_pdfs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"round_id" text NOT NULL,
	"case_id" text,
	"uploader_id" text NOT NULL,
	"filename" text NOT NULL,
	"object_key" text,
	"byte_length" integer NOT NULL,
	"sha256" text,
	"sample" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp with time zone,
	CONSTRAINT "application_pdfs_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "application_pdfs_filename_check" CHECK (length(btrim("application_pdfs"."filename")) BETWEEN 1 AND 255),
	CONSTRAINT "application_pdfs_size_check" CHECK ("application_pdfs"."byte_length" BETWEEN 1 AND 25000000),
	CONSTRAINT "application_pdfs_digest_check" CHECK ("application_pdfs"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "application_pdfs_attachment_check" CHECK ("application_pdfs"."attached_at" IS NULL OR ("application_pdfs"."case_id" IS NOT NULL AND "application_pdfs"."attached_at" >= "application_pdfs"."created_at")),
	CONSTRAINT "application_pdfs_sample_check" CHECK ("application_pdfs"."sample" IN ('proposal', 'budget', 'revised-budget')),
	CONSTRAINT "application_pdfs_bytes_check" CHECK ((("application_pdfs"."sample" IS NOT NULL AND "application_pdfs"."object_key" IS NULL AND "application_pdfs"."sha256" IS NULL) OR ("application_pdfs"."sample" IS NULL AND "application_pdfs"."object_key" IS NOT NULL AND "application_pdfs"."sha256" IS NOT NULL)) IS TRUE),
	CONSTRAINT "application_pdfs_object_key_check" CHECK ("application_pdfs"."object_key" ~ '^files/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
);
--> statement-breakpoint
CREATE TABLE "pending_file_deletions" (
	"object_key" text PRIMARY KEY NOT NULL,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_file_deletions_key_check" CHECK ("pending_file_deletions"."object_key" ~ '^files/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
);
--> statement-breakpoint
CREATE TABLE "material_draft_answers" (
	"case_id" text NOT NULL,
	"position" integer NOT NULL,
	"question_id" uuid NOT NULL,
	"question" text NOT NULL,
	"response" text NOT NULL,
	CONSTRAINT "material_draft_answers_case_id_position_pk" PRIMARY KEY("case_id","position"),
	CONSTRAINT "material_draft_answers_question_key" UNIQUE("case_id","question_id"),
	CONSTRAINT "material_draft_answers_position_check" CHECK ("material_draft_answers"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "material_drafts" (
	"case_id" text PRIMARY KEY NOT NULL,
	"base_material_version" integer NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"applicant" text NOT NULL,
	"project_period" text,
	"pdfs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested" text NOT NULL,
	"reason" text NOT NULL,
	"revision" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_drafts_base_material_version_check" CHECK ("material_drafts"."base_material_version" > 0),
	CONSTRAINT "material_drafts_kind_check" CHECK ("material_drafts"."kind" IN ('correction', 'revision')),
	CONSTRAINT "material_drafts_revision_check" CHECK ("material_drafts"."revision" >= 0),
	CONSTRAINT "material_drafts_pdfs_check" CHECK (jsonb_typeof("material_drafts"."pdfs") = 'array' AND jsonb_array_length("material_drafts"."pdfs") <= 5)
);
--> statement-breakpoint
CREATE TABLE "material_version_answers" (
	"case_id" text NOT NULL,
	"material_version" integer NOT NULL,
	"position" integer NOT NULL,
	"question_id" uuid NOT NULL,
	"question" text NOT NULL,
	"response" text NOT NULL,
	CONSTRAINT "material_version_answers_case_id_material_version_position_pk" PRIMARY KEY("case_id","material_version","position"),
	CONSTRAINT "material_version_answers_question_key" UNIQUE("case_id","material_version","question_id"),
	CONSTRAINT "material_version_answers_position_check" CHECK ("material_version_answers"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "material_version_evidence" (
	"case_id" text NOT NULL,
	"material_version" integer NOT NULL,
	"position" integer NOT NULL,
	"evidence_version" integer NOT NULL,
	"passage" text NOT NULL,
	CONSTRAINT "material_version_evidence_case_id_material_version_position_pk" PRIMARY KEY("case_id","material_version","position"),
	CONSTRAINT "material_version_evidence_position_check" CHECK ("material_version_evidence"."position" >= 0),
	CONSTRAINT "material_version_evidence_version_check" CHECK ("material_version_evidence"."evidence_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "material_versions" (
	"case_id" text NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"requested_minor_units" numeric(30, 0),
	"requested_currency" text,
	"submission_version" integer,
	"applicant_organization" text,
	"submitted_on" date,
	"project_period" text,
	"pdfs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"change_kind" text NOT NULL,
	"source_kind" text DEFAULT 'recorded_external' NOT NULL,
	"reason" text,
	"recorded_by_user_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_versions_case_id_version_pk" PRIMARY KEY("case_id","version"),
	CONSTRAINT "material_version_positive" CHECK ("material_versions"."version" > 0),
	CONSTRAINT "material_requested_check" CHECK (("material_versions"."requested_minor_units" IS NULL) = ("material_versions"."requested_currency" IS NULL) AND ("material_versions"."requested_minor_units" IS NULL OR ("material_versions"."requested_minor_units" >= 0 AND "material_versions"."requested_minor_units" <> 'NaN' AND "material_versions"."requested_currency" = 'EUR'))),
	CONSTRAINT "material_submission_check" CHECK (("material_versions"."submission_version" IS NULL AND "material_versions"."applicant_organization" IS NULL AND "material_versions"."submitted_on" IS NULL AND "material_versions"."project_period" IS NULL) OR ("material_versions"."submission_version" IS NOT NULL AND "material_versions"."submission_version" > 0)),
	CONSTRAINT "material_versions_change_kind_check" CHECK ("material_versions"."change_kind" IN ('initial', 'recorded', 'save_content', 'correction', 'revision')),
	CONSTRAINT "material_source_kind_check" CHECK ("material_versions"."source_kind" IN ('recorded_external', 'fictional_example')),
	CONSTRAINT "material_versions_pdfs_check" CHECK (jsonb_typeof("material_versions"."pdfs") = 'array' AND jsonb_array_length("material_versions"."pdfs") <= 5)
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"actor_name" text,
	"provenance" jsonb,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"target_revision" integer,
	"target_name" text,
	"round_id" text,
	"case_id" text,
	"assignment_id" text,
	"format_version" integer DEFAULT 1 NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_format_version_check" CHECK ("audit_events"."format_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_id" text DEFAULT merit_public_id() NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"affiliation" text DEFAULT '' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "contacts_owner_key" UNIQUE("organization_id","id"),
	CONSTRAINT "contacts_public_id_key" UNIQUE("public_id"),
	CONSTRAINT "contacts_identity_check" CHECK (length(btrim("contacts"."name")) > 0 OR length(btrim("contacts"."email")) > 0),
	CONSTRAINT "contacts_revision_check" CHECK ("contacts"."revision" >= 0),
	CONSTRAINT "contacts_email_check" CHECK ("contacts"."email" = lower(btrim("contacts"."email")))
);
--> statement-breakpoint
CREATE TABLE "committee_decision_versions" (
	"case_id" text NOT NULL,
	"revision" integer NOT NULL,
	"outcome" text NOT NULL,
	"amount_minor_units" numeric(30, 0) NOT NULL,
	"amount_currency" text DEFAULT 'EUR' NOT NULL,
	"conditions" text,
	"reason" text NOT NULL,
	"decided_by" text NOT NULL,
	"decision_date" date NOT NULL,
	"change_explanation" text,
	"material_version" integer,
	"actor_user_id" text,
	"actor_name" text NOT NULL,
	"provenance_interface" text,
	"provenance_client_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "committee_decision_versions_case_id_revision_pk" PRIMARY KEY("case_id","revision"),
	CONSTRAINT "committee_decision_version_positive" CHECK ("committee_decision_versions"."revision" > 0),
	CONSTRAINT "committee_decision_outcome_check" CHECK ("committee_decision_versions"."outcome" IN ('Fund', 'Fund with conditions', 'Defer', 'Decline')),
	CONSTRAINT "committee_decision_amount_check" CHECK ("committee_decision_versions"."amount_minor_units" >= 0 AND "committee_decision_versions"."amount_minor_units" <> 'NaN' AND "committee_decision_versions"."amount_currency" = 'EUR' AND (("committee_decision_versions"."outcome" IN ('Defer', 'Decline') AND "committee_decision_versions"."amount_minor_units" = 0) OR ("committee_decision_versions"."outcome" IN ('Fund', 'Fund with conditions') AND "committee_decision_versions"."amount_minor_units" > 0))),
	CONSTRAINT "committee_decision_conditions_check" CHECK (("committee_decision_versions"."outcome" = 'Fund with conditions') = ("committee_decision_versions"."conditions" IS NOT NULL AND length(btrim("committee_decision_versions"."conditions")) > 0)),
	CONSTRAINT "committee_decision_reason_check" CHECK (length(btrim("committee_decision_versions"."reason")) > 0),
	CONSTRAINT "committee_decision_decided_by_check" CHECK (length(btrim("committee_decision_versions"."decided_by")) > 0),
	CONSTRAINT "committee_decision_explanation_check" CHECK (("committee_decision_versions"."revision" = 1) = ("committee_decision_versions"."change_explanation" IS NULL) AND ("committee_decision_versions"."change_explanation" IS NULL OR length(btrim("committee_decision_versions"."change_explanation")) > 0)),
	CONSTRAINT "committee_decision_provenance_check" CHECK ((("committee_decision_versions"."provenance_interface" IS NULL AND "committee_decision_versions"."provenance_client_id" IS NULL) OR ("committee_decision_versions"."actor_user_id" IS NOT NULL AND (("committee_decision_versions"."provenance_interface" IN ('web', 'assistant') AND "committee_decision_versions"."provenance_client_id" IS NULL) OR ("committee_decision_versions"."provenance_interface" = 'mcp' AND "committee_decision_versions"."provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE),
	CONSTRAINT "committee_decision_versions_outcome_key" UNIQUE("case_id","revision","outcome")
);
--> statement-breakpoint
CREATE TABLE "decision_condition_confirmations" (
	"case_id" text NOT NULL,
	"decision_revision" integer NOT NULL,
	"outcome" text DEFAULT 'Fund with conditions' NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_condition_confirmations_case_id_decision_revision_pk" PRIMARY KEY("case_id","decision_revision"),
	CONSTRAINT "decision_condition_confirmations_outcome_check" CHECK ("decision_condition_confirmations"."outcome" IN ('Fund with conditions'))
);
--> statement-breakpoint
CREATE TABLE "grant_navigation_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"round_id" text,
	"case_id" text,
	"assignment_id" uuid,
	"position" integer NOT NULL,
	CONSTRAINT "grant_navigation_pins_target" CHECK (num_nonnulls("grant_navigation_pins"."round_id", "grant_navigation_pins"."case_id", "grant_navigation_pins"."assignment_id") = 1),
	CONSTRAINT "grant_navigation_pins_position" CHECK ("grant_navigation_pins"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "access_request_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "access_request_limits_attempts_check" CHECK ("access_request_limits"."attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" text,
	CONSTRAINT "access_requests_email_key" UNIQUE("email"),
	CONSTRAINT "access_requests_email_check" CHECK ("access_requests"."email" = lower(btrim("access_requests"."email")))
);
--> statement-breakpoint
CREATE TABLE "demo_entry_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "demo_entry_limits_attempts_check" CHECK ("demo_entry_limits"."attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"email" text,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"administration" text DEFAULT 'none' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "memberships_pkey" PRIMARY KEY("organization_id","user_id"),
	CONSTRAINT "memberships_id_key" UNIQUE("id"),
	CONSTRAINT "memberships_administration_check" CHECK ("memberships"."administration" IN ('none', 'administrator', 'owner')),
	CONSTRAINT "memberships_role_check" CHECK ("memberships"."role" IN ('member', 'program_manager', 'reviewer', 'committee_reader')),
	CONSTRAINT "memberships_version_check" CHECK ("memberships"."version" >= 0),
	CONSTRAINT "memberships_email_check" CHECK ("memberships"."email" = lower(btrim("memberships"."email"))),
	CONSTRAINT "memberships_access_check" CHECK ("memberships"."administration" <> 'owner' OR "memberships"."role" = 'program_manager'),
	CONSTRAINT "memberships_email_key" UNIQUE("organization_id","email")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"kind" text DEFAULT 'standard' NOT NULL,
	"demo_expires_at" timestamp with time zone,
	"demo_seed_version" integer,
	CONSTRAINT "organizations_slug_key" UNIQUE("slug"),
	CONSTRAINT "organizations_demo_check" CHECK (("organizations"."kind" = 'standard' AND "organizations"."demo_expires_at" IS NULL AND "organizations"."demo_seed_version" IS NULL) OR ("organizations"."kind" = 'demo' AND "organizations"."demo_expires_at" IS NOT NULL AND "organizations"."demo_seed_version" IS NOT NULL AND "organizations"."demo_seed_version" > 0)),
	CONSTRAINT "organizations_slug_check" CHECK ("organizations"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("organizations"."slug") <= 80 AND "organizations"."slug" NOT IN ('sign-in', 'organizations'))
);
--> statement-breakpoint
CREATE TABLE "organization_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"purpose" text DEFAULT 'provisioning' NOT NULL,
	"administration" text DEFAULT 'owner' NOT NULL,
	"role" text DEFAULT 'program_manager' NOT NULL,
	"dispatch_ciphertext" text,
	"token_hash" text NOT NULL,
	"invited_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"accepted_by" text,
	"delivery" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "organization_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "organization_invitations_access_check" CHECK (("organization_invitations"."purpose" = 'provisioning' AND "organization_invitations"."administration" = 'owner' AND "organization_invitations"."role" = 'program_manager') OR ("organization_invitations"."purpose" = 'team' AND "organization_invitations"."administration" IN ('none', 'administrator') AND "organization_invitations"."role" IN ('member', 'program_manager', 'reviewer'))),
	CONSTRAINT "organization_invitations_delivery_check" CHECK ("organization_invitations"."delivery" IN ('pending', 'sent', 'failed')),
	CONSTRAINT "organization_invitations_email_check" CHECK ("organization_invitations"."email" = lower(btrim("organization_invitations"."email"))),
	CONSTRAINT "organization_invitations_lifecycle_check" CHECK (("organization_invitations"."revoked_at" IS NULL OR "organization_invitations"."accepted_at" IS NULL)
        AND ("organization_invitations"."accepted_at" IS NULL) = ("organization_invitations"."accepted_by" IS NULL)),
	CONSTRAINT "organization_invitations_expiry_check" CHECK ("organization_invitations"."expires_at" > "organization_invitations"."created_at")
);
--> statement-breakpoint
CREATE TABLE "recommendation_versions" (
	"case_id" text NOT NULL,
	"revision" integer NOT NULL,
	"material_version" integer,
	"recorded_date" date,
	"position" text NOT NULL,
	"allocation_minor_units" numeric(30, 0) NOT NULL,
	"allocation_currency" text DEFAULT 'EUR' NOT NULL,
	"reasoning" text NOT NULL,
	"author_user_id" text,
	"author_name" text,
	"author_provenance_interface" text,
	"author_provenance_client_id" text,
	"actor_user_id" text,
	"provenance_interface" text,
	"provenance_client_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recommendation_versions_case_id_revision_pk" PRIMARY KEY("case_id","revision"),
	CONSTRAINT "recommendation_version_positive" CHECK ("recommendation_versions"."revision" > 0),
	CONSTRAINT "recommendation_position_check" CHECK ("recommendation_versions"."position" IN ('Fund', 'Fund with a condition', 'Defer')),
	CONSTRAINT "recommendation_allocation_check" CHECK ("recommendation_versions"."allocation_minor_units" >= 0 AND "recommendation_versions"."allocation_minor_units" <> 'NaN' AND "recommendation_versions"."allocation_currency" = 'EUR' AND (("recommendation_versions"."position" = 'Defer' AND "recommendation_versions"."allocation_minor_units" = 0) OR ("recommendation_versions"."position" IN ('Fund', 'Fund with a condition') AND "recommendation_versions"."allocation_minor_units" > 0))),
	CONSTRAINT "recommendation_reasoning_check" CHECK (length(btrim("recommendation_versions"."reasoning")) > 0),
	CONSTRAINT "recommendation_recorded_check" CHECK (("recommendation_versions"."recorded_date" IS NULL) = ("recommendation_versions"."material_version" IS NULL)),
	CONSTRAINT "recommendation_author_check" CHECK ("recommendation_versions"."author_name" IS NOT NULL OR ("recommendation_versions"."author_user_id" IS NULL AND "recommendation_versions"."author_provenance_interface" IS NULL AND "recommendation_versions"."author_provenance_client_id" IS NULL)),
	CONSTRAINT "recommendation_author_provenance_check" CHECK ((("recommendation_versions"."author_provenance_interface" IS NULL AND "recommendation_versions"."author_provenance_client_id" IS NULL) OR ((("recommendation_versions"."author_provenance_interface" IN ('web', 'assistant') AND "recommendation_versions"."author_provenance_client_id" IS NULL) OR ("recommendation_versions"."author_provenance_interface" = 'mcp' AND "recommendation_versions"."author_provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE),
	CONSTRAINT "recommendation_provenance_check" CHECK ((("recommendation_versions"."provenance_interface" IS NULL AND "recommendation_versions"."provenance_client_id" IS NULL) OR ("recommendation_versions"."actor_user_id" IS NOT NULL AND (("recommendation_versions"."provenance_interface" IN ('web', 'assistant') AND "recommendation_versions"."provenance_client_id" IS NULL) OR ("recommendation_versions"."provenance_interface" = 'mcp' AND "recommendation_versions"."provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "review_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"case_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"email" text NOT NULL,
	"reviewer_user_id" text,
	"membership_id" uuid NOT NULL,
	"access_revoked_at" timestamp with time zone,
	"manager_user_id" text NOT NULL,
	"manager_name" text NOT NULL,
	"manager_email" text NOT NULL,
	"due_date" date,
	"status" text DEFAULT 'invited' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"accepted_at" timestamp with time zone,
	"assessment_id" uuid,
	"conflict" text DEFAULT '' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_assignments_request_key" UNIQUE("case_id","request_id"),
	CONSTRAINT "review_assignment_status" CHECK ("review_assignments"."status" IN ('invited', 'accepted', 'submitted', 'conflict', 'cancelled', 'declined')),
	CONSTRAINT "review_assignment_revision" CHECK ("review_assignments"."revision" >= 0),
	CONSTRAINT "review_assignment_identity" CHECK ("review_assignments"."status" NOT IN ('accepted', 'submitted') OR ("review_assignments"."reviewer_user_id" IS NOT NULL AND "review_assignments"."accepted_at" IS NOT NULL)),
	CONSTRAINT "review_assignment_submission" CHECK ("review_assignments"."status" <> 'submitted' OR "review_assignments"."assessment_id" IS NOT NULL),
	CONSTRAINT "review_assignments_email_check" CHECK ("review_assignments"."email" = lower(btrim("review_assignments"."email")))
);
--> statement-breakpoint
CREATE TABLE "reviewer_command_receipts" (
	"assignment_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"action" text NOT NULL,
	"result_revision" integer NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviewer_command_receipts_assignment_id_command_id_pk" PRIMARY KEY("assignment_id","command_id"),
	CONSTRAINT "reviewer_command_receipts_action_check" CHECK ("reviewer_command_receipts"."action" IN ('invite', 'cancel', 'reinstate', 'clear_conflict', 'resend', 'retry_notification', 'accept', 'decline', 'report_conflict', 'submit')),
	CONSTRAINT "reviewer_command_receipts_revision_check" CHECK ("reviewer_command_receipts"."result_revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "reviewer_draft_observations" (
	"assignment_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"criterion_id" uuid,
	"criterion" text NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "reviewer_draft_observations_assignment_id_position_pk" PRIMARY KEY("assignment_id","position"),
	CONSTRAINT "reviewer_draft_observations_position_check" CHECK ("reviewer_draft_observations"."position" >= 0),
	CONSTRAINT "reviewer_draft_observations_criterion_check" CHECK (length("reviewer_draft_observations"."criterion") <= 200),
	CONSTRAINT "reviewer_draft_observations_text_check" CHECK (length("reviewer_draft_observations"."text") <= 5000)
);
--> statement-breakpoint
CREATE TABLE "reviewer_drafts" (
	"assignment_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"position" text,
	"amount" text,
	"reasoning" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"last_command_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviewer_draft_revision" CHECK ("reviewer_drafts"."revision" >= 0),
	CONSTRAINT "reviewer_draft_position_check" CHECK ("reviewer_drafts"."position" is null or "reviewer_drafts"."position" in ('Fund', 'Fund with a condition', 'Defer', 'Decline')),
	CONSTRAINT "reviewer_draft_amount_check" CHECK ("reviewer_drafts"."amount" is null or length("reviewer_drafts"."amount") <= 32),
	CONSTRAINT "reviewer_draft_reasoning_check" CHECK (length("reviewer_drafts"."reasoning") <= 20000),
	CONSTRAINT "reviewer_draft_note_check" CHECK (length("reviewer_drafts"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "reviewer_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"delivery_manager_user_id" text,
	"kind" text NOT NULL,
	"recipient" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviewer_messages_kind_check" CHECK ("reviewer_messages"."kind" IN ('invitation', 'submission')),
	CONSTRAINT "reviewer_messages_status_check" CHECK ("reviewer_messages"."status" IN ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "assessment_version_observations" (
	"case_id" text NOT NULL,
	"assessment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"position" integer NOT NULL,
	"criterion_id" uuid,
	"criterion" text NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "assessment_version_observations_case_id_assessment_id_version_position_pk" PRIMARY KEY("case_id","assessment_id","version","position"),
	CONSTRAINT "assessment_version_observations_version_check" CHECK ("assessment_version_observations"."version" > 0),
	CONSTRAINT "assessment_version_observations_position_check" CHECK ("assessment_version_observations"."position" >= 0),
	CONSTRAINT "assessment_version_observations_criterion_check" CHECK (length("assessment_version_observations"."criterion") <= 200),
	CONSTRAINT "assessment_version_observations_text_check" CHECK (length("assessment_version_observations"."text") <= 5000)
);
--> statement-breakpoint
CREATE TABLE "assessment_versions" (
	"organization_id" text NOT NULL,
	"case_id" text NOT NULL,
	"assessment_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"material_version" integer,
	"criteria_round_id" text,
	"criteria_version" integer,
	"assessed_on" date,
	"position" text,
	"amount_minor_units" numeric(30, 0),
	"amount_currency" text,
	"reasoning" text NOT NULL,
	"recorder_user_id" text,
	"recorder_name" text,
	"recorder_recorded_at" timestamp with time zone,
	"recorder_provenance_interface" text,
	"recorder_provenance_client_id" text,
	"note" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_versions_case_id_assessment_id_version_pk" PRIMARY KEY("case_id","assessment_id","version"),
	CONSTRAINT "assessment_versions_version_check" CHECK ("assessment_versions"."version" > 0),
	CONSTRAINT "assessment_versions_criteria_pair_check" CHECK (("assessment_versions"."criteria_round_id" is null) = ("assessment_versions"."criteria_version" is null)),
	CONSTRAINT "assessment_versions_position_check" CHECK ("assessment_versions"."position" is null or "assessment_versions"."position" in ('Fund', 'Fund with a condition', 'Defer', 'Decline')),
	CONSTRAINT "assessment_versions_amount_check" CHECK (("assessment_versions"."amount_minor_units" is null) = ("assessment_versions"."amount_currency" is null) and ("assessment_versions"."amount_minor_units" is null or ("assessment_versions"."amount_minor_units" >= 0 and "assessment_versions"."amount_minor_units" <> 'NaN' and "assessment_versions"."amount_currency" = 'EUR'))),
	CONSTRAINT "assessment_versions_position_amount_check" CHECK ("assessment_versions"."position" is null or "assessment_versions"."amount_minor_units" is null or ("assessment_versions"."position" in ('Decline', 'Defer')) = ("assessment_versions"."amount_minor_units" = 0)),
	CONSTRAINT "assessment_versions_reasoning_check" CHECK (length(btrim("assessment_versions"."reasoning")) > 0 and length("assessment_versions"."reasoning") <= 20000),
	CONSTRAINT "assessment_versions_note_check" CHECK (length("assessment_versions"."note") <= 2000),
	CONSTRAINT "assessment_versions_recorder_check" CHECK ((("assessment_versions"."recorder_user_id" is null) = ("assessment_versions"."recorder_name" is null)) and (("assessment_versions"."recorder_user_id" is null) = ("assessment_versions"."recorder_recorded_at" is null))),
	CONSTRAINT "assessment_versions_recorder_provenance_check" CHECK ((("assessment_versions"."recorder_provenance_interface" IS NULL AND "assessment_versions"."recorder_provenance_client_id" IS NULL) OR ("assessment_versions"."recorder_user_id" IS NOT NULL AND (("assessment_versions"."recorder_provenance_interface" IN ('web', 'assistant') AND "assessment_versions"."recorder_provenance_client_id" IS NULL) OR ("assessment_versions"."recorder_provenance_interface" = 'mcp' AND "assessment_versions"."recorder_provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "assessments" (
	"organization_id" text NOT NULL,
	"case_id" text NOT NULL,
	"id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"reviewer" text NOT NULL,
	"request_id" uuid,
	"previous_id" uuid,
	"author_user_id" text,
	"position" integer NOT NULL,
	CONSTRAINT "assessments_case_id_id_pk" PRIMARY KEY("case_id","id"),
	CONSTRAINT "assessments_request_key" UNIQUE("case_id","request_id"),
	CONSTRAINT "assessments_position_check" CHECK ("assessments"."position" >= 0),
	CONSTRAINT "assessments_previous_check" CHECK ("assessments"."previous_id" IS NULL OR "assessments"."previous_id" <> "assessments"."id")
);
--> statement-breakpoint
CREATE TABLE "review_requests" (
	"organization_id" text NOT NULL,
	"case_id" text NOT NULL,
	"id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"reviewer" text NOT NULL,
	"material_version" integer NOT NULL,
	"criteria_round_id" text NOT NULL,
	"criteria_version" integer NOT NULL,
	"status" text NOT NULL,
	"recorder_user_id" text,
	"recorder_name" text,
	"recorder_recorded_at" timestamp with time zone,
	"recorder_provenance_interface" text,
	"recorder_provenance_client_id" text,
	"closed_by_user_id" text,
	"closed_by_name" text,
	"closed_by_recorded_at" timestamp with time zone,
	"closed_by_provenance_interface" text,
	"closed_by_provenance_client_id" text,
	"closed_cause" text,
	"position" integer NOT NULL,
	CONSTRAINT "review_requests_case_id_id_pk" PRIMARY KEY("case_id","id"),
	CONSTRAINT "review_requests_status_check" CHECK ("review_requests"."status" IN ('outstanding', 'received', 'cancelled')),
	CONSTRAINT "review_requests_position_check" CHECK ("review_requests"."position" >= 0),
	CONSTRAINT "review_requests_recorder_check" CHECK ((("review_requests"."recorder_user_id" is null) = ("review_requests"."recorder_name" is null)) and (("review_requests"."recorder_user_id" is null) = ("review_requests"."recorder_recorded_at" is null))),
	CONSTRAINT "review_requests_recorder_provenance_check" CHECK ((("review_requests"."recorder_provenance_interface" IS NULL AND "review_requests"."recorder_provenance_client_id" IS NULL) OR ("review_requests"."recorder_user_id" IS NOT NULL AND (("review_requests"."recorder_provenance_interface" IN ('web', 'assistant') AND "review_requests"."recorder_provenance_client_id" IS NULL) OR ("review_requests"."recorder_provenance_interface" = 'mcp' AND "review_requests"."recorder_provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE),
	CONSTRAINT "review_requests_closed_by_check" CHECK ((("review_requests"."closed_by_user_id" is null) = ("review_requests"."closed_by_name" is null)) and (("review_requests"."closed_by_user_id" is null) = ("review_requests"."closed_by_recorded_at" is null))),
	CONSTRAINT "review_requests_closed_by_provenance_check" CHECK ((("review_requests"."closed_by_provenance_interface" IS NULL AND "review_requests"."closed_by_provenance_client_id" IS NULL) OR ("review_requests"."closed_by_user_id" IS NOT NULL AND (("review_requests"."closed_by_provenance_interface" IN ('web', 'assistant') AND "review_requests"."closed_by_provenance_client_id" IS NULL) OR ("review_requests"."closed_by_provenance_interface" = 'mcp' AND "review_requests"."closed_by_provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE),
	CONSTRAINT "review_requests_closed_cause_check" CHECK ("review_requests"."closed_cause" is null or ("review_requests"."closed_by_user_id" is not null and "review_requests"."closed_cause" in ('application_withdrawn', 'round_ended'))),
	CONSTRAINT "review_requests_closure_status_check" CHECK (("review_requests"."status" <> 'outstanding' OR "review_requests"."closed_by_user_id" IS NULL)
        AND ("review_requests"."status" <> 'cancelled' OR "review_requests"."closed_by_user_id" IS NOT NULL)
        AND ("review_requests"."status" = 'cancelled' OR "review_requests"."closed_cause" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "review_states" (
	"case_id" text PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "review_states_revision_check" CHECK ("review_states"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "criteria_version_items" (
	"round_id" text NOT NULL,
	"version" integer NOT NULL,
	"position" integer NOT NULL,
	"criterion_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	CONSTRAINT "criteria_version_items_round_id_version_position_pk" PRIMARY KEY("round_id","version","position"),
	CONSTRAINT "criteria_version_items_criterion_key" UNIQUE("round_id","version","criterion_id"),
	CONSTRAINT "criteria_version_items_position_check" CHECK ("criteria_version_items"."position" >= 0),
	CONSTRAINT "criteria_version_items_title_check" CHECK (length(btrim("criteria_version_items"."title")) > 0)
);
--> statement-breakpoint
CREATE TABLE "criteria_versions" (
	"round_id" text NOT NULL,
	"version" integer NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "criteria_versions_round_id_version_pk" PRIMARY KEY("round_id","version"),
	CONSTRAINT "criteria_version_positive" CHECK ("criteria_versions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "funding_rounds" (
	"id" text PRIMARY KEY DEFAULT merit_public_id() NOT NULL,
	"organization_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"manager_user_id" text,
	"manager_name" text NOT NULL,
	"title" text NOT NULL,
	"purpose" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"budget_established" boolean DEFAULT false NOT NULL,
	"budget_previously_established" boolean DEFAULT false NOT NULL,
	"budget_minor_units" numeric(30, 0),
	"meeting_date" date,
	"snapshot_date" date NOT NULL,
	"ended_at" timestamp with time zone,
	"decision_status" text NOT NULL,
	"criteria_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "funding_rounds_owner_key" UNIQUE("organization_id","id"),
	CONSTRAINT "funding_rounds_revision_check" CHECK ("funding_rounds"."revision" >= 0),
	CONSTRAINT "funding_rounds_currency_check" CHECK ("funding_rounds"."currency" = 'EUR'),
	CONSTRAINT "funding_rounds_budget_check" CHECK ("funding_rounds"."budget_minor_units" >= 0 AND "funding_rounds"."budget_minor_units" <> 'NaN'),
	CONSTRAINT "funding_rounds_decision_status_check" CHECK (length(btrim("funding_rounds"."decision_status")) > 0),
	CONSTRAINT "funding_rounds_criteria_version_check" CHECK ("funding_rounds"."criteria_version" > 0),
	CONSTRAINT "funding_rounds_budget_established_check" CHECK ("funding_rounds"."budget_established" = ("funding_rounds"."budget_minor_units" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "round_creation_receipts" (
	"organization_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"round_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "round_creation_receipts_organization_id_request_id_pk" PRIMARY KEY("organization_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "app_users" (
	"id" text PRIMARY KEY NOT NULL,
	"clerk_user_id" text,
	"name" text,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "app_users_clerk_user_id_key" UNIQUE("clerk_user_id")
);
--> statement-breakpoint
CREATE TABLE "guest_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_review_citations" (
	"organization_id" text NOT NULL,
	"ai_review_id" uuid NOT NULL,
	"section_ordinal" integer NOT NULL,
	"kind" text DEFAULT 'claim' NOT NULL,
	"item_ordinal" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"source" text NOT NULL,
	"quote" text NOT NULL,
	"part" text,
	CONSTRAINT "ai_review_citations_organization_id_ai_review_id_section_ordinal_item_ordinal_ordinal_pk" PRIMARY KEY("organization_id","ai_review_id","section_ordinal","item_ordinal","ordinal"),
	CONSTRAINT "ai_review_citations_kind_check" CHECK ("ai_review_citations"."kind" IN ('claim')),
	CONSTRAINT "ai_review_citations_ordinal_check" CHECK ("ai_review_citations"."ordinal" >= 0),
	CONSTRAINT "ai_review_citations_source_check" CHECK (length(btrim("ai_review_citations"."source")) > 0),
	CONSTRAINT "ai_review_citations_quote_check" CHECK (length(btrim("ai_review_citations"."quote")) > 0),
	CONSTRAINT "ai_review_citations_quote_length_check" CHECK (length("ai_review_citations"."quote") <= 500),
	CONSTRAINT "ai_review_citations_part_check" CHECK ((
        "ai_review_citations"."source" in ('title', 'applicant', 'requested', 'projectPeriod', 'submittedOn')
        and "ai_review_citations"."part" is null
      ) or (
        "ai_review_citations"."source" not in ('title', 'applicant', 'requested', 'projectPeriod', 'submittedOn')
        and ("ai_review_citations"."part" is null or "ai_review_citations"."part" in ('question', 'response'))
      ))
);
--> statement-breakpoint
CREATE TABLE "ai_review_items" (
	"organization_id" text NOT NULL,
	"ai_review_id" uuid NOT NULL,
	"section_ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "ai_review_items_organization_id_ai_review_id_section_ordinal_kind_ordinal_pk" PRIMARY KEY("organization_id","ai_review_id","section_ordinal","kind","ordinal"),
	CONSTRAINT "ai_review_items_kind_check" CHECK ("ai_review_items"."kind" IN ('claim', 'gap', 'strength', 'weakness', 'concern')),
	CONSTRAINT "ai_review_items_ordinal_check" CHECK ("ai_review_items"."ordinal" >= 0),
	CONSTRAINT "ai_review_items_text_check" CHECK (length(btrim("ai_review_items"."text")) > 0),
	CONSTRAINT "ai_review_items_text_length_check" CHECK (length("ai_review_items"."text") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "ai_review_questions" (
	"organization_id" text NOT NULL,
	"ai_review_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "ai_review_questions_organization_id_ai_review_id_ordinal_pk" PRIMARY KEY("organization_id","ai_review_id","ordinal"),
	CONSTRAINT "ai_review_questions_ordinal_check" CHECK ("ai_review_questions"."ordinal" >= 0),
	CONSTRAINT "ai_review_questions_text_check" CHECK (length(btrim("ai_review_questions"."text")) > 0),
	CONSTRAINT "ai_review_questions_text_length_check" CHECK (length("ai_review_questions"."text") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "ai_review_sections" (
	"organization_id" text NOT NULL,
	"ai_review_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"criterion_id" uuid,
	"criterion_title" text NOT NULL,
	CONSTRAINT "ai_review_sections_organization_id_ai_review_id_ordinal_pk" PRIMARY KEY("organization_id","ai_review_id","ordinal"),
	CONSTRAINT "ai_review_sections_ordinal_check" CHECK ("ai_review_sections"."ordinal" >= 0),
	CONSTRAINT "ai_review_sections_title_check" CHECK (length(btrim("ai_review_sections"."criterion_title")) > 0),
	CONSTRAINT "ai_review_sections_title_length_check" CHECK (length("ai_review_sections"."criterion_title") <= 200)
);
--> statement-breakpoint
CREATE TABLE "ai_review_runs" (
	"organization_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"round_id" text NOT NULL,
	"application_version" integer NOT NULL,
	"criteria_version" integer NOT NULL,
	"user_id" text NOT NULL,
	"provenance_interface" text NOT NULL,
	"provenance_client_id" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"state" text NOT NULL,
	"retry_at" timestamp with time zone,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_review_runs_organization_id_run_id_pk" PRIMARY KEY("organization_id","run_id"),
	CONSTRAINT "ai_review_runs_case_key" UNIQUE("organization_id","run_id","case_id"),
	CONSTRAINT "ai_review_runs_application_version_check" CHECK ("ai_review_runs"."application_version" > 0),
	CONSTRAINT "ai_review_runs_criteria_version_check" CHECK ("ai_review_runs"."criteria_version" > 0),
	CONSTRAINT "ai_review_runs_provider_check" CHECK (length(btrim("ai_review_runs"."provider")) > 0),
	CONSTRAINT "ai_review_runs_model_check" CHECK (length(btrim("ai_review_runs"."model")) > 0),
	CONSTRAINT "ai_review_runs_state_check" CHECK ("ai_review_runs"."state" IN ('queued', 'running', 'saved', 'failed', 'cancelled', 'unconfirmed')),
	CONSTRAINT "ai_review_runs_provenance_check" CHECK ((("ai_review_runs"."provenance_interface" IS NULL AND "ai_review_runs"."provenance_client_id" IS NULL) OR ((("ai_review_runs"."provenance_interface" IN ('web', 'assistant') AND "ai_review_runs"."provenance_client_id" IS NULL) OR ("ai_review_runs"."provenance_interface" = 'mcp' AND "ai_review_runs"."provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "ai_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"application_version" integer NOT NULL,
	"round_id" text NOT NULL,
	"criteria_version" integer NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"run_by_user_id" text NOT NULL,
	"run_by_name" text NOT NULL,
	"provenance_interface" text NOT NULL,
	"provenance_client_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"position" text NOT NULL,
	"amount_minor_units" numeric(30, 0) NOT NULL,
	"amount_currency" text NOT NULL,
	"reasoning" text NOT NULL,
	CONSTRAINT "ai_reviews_run_key" UNIQUE("organization_id","run_id"),
	CONSTRAINT "ai_reviews_organization_id_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "ai_reviews_application_version_check" CHECK ("ai_reviews"."application_version" > 0),
	CONSTRAINT "ai_reviews_criteria_version_check" CHECK ("ai_reviews"."criteria_version" > 0),
	CONSTRAINT "ai_reviews_provider_check" CHECK (length(btrim("ai_reviews"."provider")) > 0),
	CONSTRAINT "ai_reviews_model_check" CHECK (length(btrim("ai_reviews"."model")) > 0),
	CONSTRAINT "ai_reviews_position_check" CHECK ("ai_reviews"."position" IN ('Fund', 'Fund with a condition', 'Defer', 'Decline')),
	CONSTRAINT "ai_reviews_amount_check" CHECK ("ai_reviews"."amount_minor_units" >= 0 and "ai_reviews"."amount_minor_units" <> 'NaN' and "ai_reviews"."amount_currency" = 'EUR'),
	CONSTRAINT "ai_reviews_position_amount_check" CHECK (("ai_reviews"."position" in ('Decline', 'Defer')) = ("ai_reviews"."amount_minor_units" = 0)),
	CONSTRAINT "ai_reviews_reasoning_check" CHECK (length(btrim("ai_reviews"."reasoning")) > 0 and length("ai_reviews"."reasoning") <= 20000),
	CONSTRAINT "ai_reviews_provenance_check" CHECK ((("ai_reviews"."provenance_interface" IS NULL AND "ai_reviews"."provenance_client_id" IS NULL) OR ((("ai_reviews"."provenance_interface" IN ('web', 'assistant') AND "ai_reviews"."provenance_client_id" IS NULL) OR ("ai_reviews"."provenance_interface" = 'mcp' AND "ai_reviews"."provenance_client_id" ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')))) IS TRUE)
);
--> statement-breakpoint
ALTER TABLE "application_cases" ADD CONSTRAINT "application_cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_cases" ADD CONSTRAINT "application_cases_organization_id_round_id_funding_rounds_organization_id_id_fk" FOREIGN KEY ("organization_id","round_id") REFERENCES "public"."funding_rounds"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_cases" ADD CONSTRAINT "application_cases_organization_id_contact_id_contacts_organization_id_id_fk" FOREIGN KEY ("organization_id","contact_id") REFERENCES "public"."contacts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_creation_receipts" ADD CONSTRAINT "application_creation_receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD CONSTRAINT "application_pdfs_uploader_id_app_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD CONSTRAINT "application_pdfs_organization_id_round_id_funding_rounds_organization_id_id_fk" FOREIGN KEY ("organization_id","round_id") REFERENCES "public"."funding_rounds"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD CONSTRAINT "application_pdfs_case_fk" FOREIGN KEY ("organization_id","round_id","case_id") REFERENCES "public"."application_cases"("organization_id","round_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_draft_answers" ADD CONSTRAINT "material_draft_answers_case_id_material_drafts_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."material_drafts"("case_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_drafts" ADD CONSTRAINT "material_drafts_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_drafts" ADD CONSTRAINT "material_drafts_case_id_base_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","base_material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_version_answers" ADD CONSTRAINT "material_version_answers_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_version_evidence" ADD CONSTRAINT "material_version_evidence_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_versions" ADD CONSTRAINT "material_versions_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_versions" ADD CONSTRAINT "material_versions_recorded_by_user_id_app_users_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_app_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_decision_versions" ADD CONSTRAINT "committee_decision_versions_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_decision_versions" ADD CONSTRAINT "committee_decision_versions_actor_user_id_app_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_decision_versions" ADD CONSTRAINT "committee_decision_versions_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_condition_confirmations" ADD CONSTRAINT "decision_condition_confirmations_decision_fk" FOREIGN KEY ("case_id","decision_revision","outcome") REFERENCES "public"."committee_decision_versions"("case_id","revision","outcome") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_condition_confirmations_decision_idx" ON "decision_condition_confirmations" USING btree ("case_id","decision_revision","outcome");--> statement-breakpoint
ALTER TABLE "grant_navigation_pins" ADD CONSTRAINT "grant_navigation_pins_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grant_navigation_pins" ADD CONSTRAINT "grant_navigation_pins_round_id_funding_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."funding_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grant_navigation_pins" ADD CONSTRAINT "grant_navigation_pins_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grant_navigation_pins" ADD CONSTRAINT "grant_navigation_pins_assignment_id_review_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_reviewed_by_app_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_invited_by_app_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_accepted_by_app_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_versions" ADD CONSTRAINT "recommendation_versions_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_versions" ADD CONSTRAINT "recommendation_versions_actor_user_id_app_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_versions" ADD CONSTRAINT "recommendation_versions_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_reviewer_user_id_app_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_manager_user_id_app_users_id_fk" FOREIGN KEY ("manager_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_organization_id_case_id_application_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."application_cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_case_id_request_id_review_requests_case_id_id_fk" FOREIGN KEY ("case_id","request_id") REFERENCES "public"."review_requests"("case_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_case_id_assessment_id_assessments_case_id_id_fk" FOREIGN KEY ("case_id","assessment_id") REFERENCES "public"."assessments"("case_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviewer_command_receipts" ADD CONSTRAINT "reviewer_command_receipts_assignment_id_review_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviewer_draft_observations" ADD CONSTRAINT "reviewer_draft_observations_assignment_id_reviewer_drafts_assignment_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."reviewer_drafts"("assignment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviewer_drafts" ADD CONSTRAINT "reviewer_drafts_assignment_id_review_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviewer_messages" ADD CONSTRAINT "reviewer_messages_delivery_manager_user_id_app_users_id_fk" FOREIGN KEY ("delivery_manager_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviewer_messages" ADD CONSTRAINT "reviewer_messages_assignment_id_review_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_version_observations" ADD CONSTRAINT "assessment_version_observations_case_id_assessment_id_version_assessment_versions_case_id_assessment_id_version_fk" FOREIGN KEY ("case_id","assessment_id","version") REFERENCES "public"."assessment_versions"("case_id","assessment_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD CONSTRAINT "assessment_versions_organization_id_case_id_application_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."application_cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD CONSTRAINT "assessment_versions_case_round_fk" FOREIGN KEY ("organization_id","criteria_round_id","case_id") REFERENCES "public"."application_cases"("organization_id","round_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD CONSTRAINT "assessment_versions_case_id_assessment_id_assessments_case_id_id_fk" FOREIGN KEY ("case_id","assessment_id") REFERENCES "public"."assessments"("case_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD CONSTRAINT "assessment_versions_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD CONSTRAINT "assessment_versions_criteria_round_id_criteria_version_criteria_versions_round_id_version_fk" FOREIGN KEY ("criteria_round_id","criteria_version") REFERENCES "public"."criteria_versions"("round_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_author_user_id_app_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_organization_id_case_id_application_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."application_cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_organization_id_contact_id_contacts_organization_id_id_fk" FOREIGN KEY ("organization_id","contact_id") REFERENCES "public"."contacts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_case_id_request_id_review_requests_case_id_id_fk" FOREIGN KEY ("case_id","request_id") REFERENCES "public"."review_requests"("case_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_case_fk" FOREIGN KEY ("organization_id","criteria_round_id","case_id") REFERENCES "public"."application_cases"("organization_id","round_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_organization_id_contact_id_contacts_organization_id_id_fk" FOREIGN KEY ("organization_id","contact_id") REFERENCES "public"."contacts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_case_id_material_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","material_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_criteria_round_id_criteria_version_criteria_versions_round_id_version_fk" FOREIGN KEY ("criteria_round_id","criteria_version") REFERENCES "public"."criteria_versions"("round_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_states" ADD CONSTRAINT "review_states_case_id_application_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."application_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "criteria_version_items" ADD CONSTRAINT "criteria_version_items_round_id_version_criteria_versions_round_id_version_fk" FOREIGN KEY ("round_id","version") REFERENCES "public"."criteria_versions"("round_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "criteria_versions" ADD CONSTRAINT "criteria_versions_round_id_funding_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."funding_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funding_rounds" ADD CONSTRAINT "funding_rounds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funding_rounds" ADD CONSTRAINT "funding_rounds_manager_user_id_app_users_id_fk" FOREIGN KEY ("manager_user_id") REFERENCES "public"."app_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_creation_receipts" ADD CONSTRAINT "round_creation_receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_cases_contact_idx" ON "application_cases" USING btree ("organization_id","contact_id");--> statement-breakpoint
CREATE INDEX "application_cases_current_material_idx" ON "application_cases" USING btree ("id","material_version");--> statement-breakpoint
CREATE INDEX "application_pdfs_round_idx" ON "application_pdfs" USING btree ("organization_id","round_id","case_id");--> statement-breakpoint
CREATE INDEX "application_pdfs_case_idx" ON "application_pdfs" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "application_pdfs_uploader_idx" ON "application_pdfs" USING btree ("uploader_id");--> statement-breakpoint
CREATE INDEX "application_pdfs_staged_idx" ON "application_pdfs" USING btree ("organization_id","created_at") WHERE "application_pdfs"."attached_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pending_file_deletions_queue_idx" ON "pending_file_deletions" USING btree ("enqueued_at","object_key");--> statement-breakpoint
CREATE INDEX "material_drafts_base_material_idx" ON "material_drafts" USING btree ("case_id","base_material_version");--> statement-breakpoint
CREATE INDEX "material_versions_recorded_by_idx" ON "material_versions" USING btree ("recorded_by_user_id");--> statement-breakpoint
CREATE INDEX "audit_events_workspace_time_idx" ON "audit_events" USING btree ("organization_id","recorded_at","id");--> statement-breakpoint
CREATE INDEX "audit_events_subject_idx" ON "audit_events" USING btree ("organization_id","target_type","target_id","target_revision") WHERE "audit_events"."target_revision" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_events_subject_time_idx" ON "audit_events" USING btree ("organization_id","target_type","target_id","recorded_at","id");--> statement-breakpoint
CREATE INDEX "audit_events_round_time_idx" ON "audit_events" USING btree ("organization_id","round_id","recorded_at","id") WHERE "audit_events"."round_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_events_actor_user_idx" ON "audit_events" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "audit_events_actor_time_idx" ON "audit_events" USING btree ("organization_id","actor_user_id","recorded_at","id");--> statement-breakpoint
CREATE INDEX "audit_events_assignment_idx" ON "audit_events" USING btree ("organization_id","assignment_id","recorded_at","id") WHERE "audit_events"."assignment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "committee_decision_versions_material_idx" ON "committee_decision_versions" USING btree ("case_id","material_version");--> statement-breakpoint
CREATE INDEX "committee_decision_versions_actor_user_idx" ON "committee_decision_versions" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "grant_navigation_pins_round_idx" ON "grant_navigation_pins" USING btree ("round_id");--> statement-breakpoint
CREATE INDEX "grant_navigation_pins_case_idx" ON "grant_navigation_pins" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "grant_navigation_pins_assignment_idx" ON "grant_navigation_pins" USING btree ("assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "grant_navigation_pins_round" ON "grant_navigation_pins" USING btree ("user_id","round_id") WHERE "grant_navigation_pins"."round_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "grant_navigation_pins_application" ON "grant_navigation_pins" USING btree ("user_id","case_id") WHERE "grant_navigation_pins"."case_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "grant_navigation_pins_review" ON "grant_navigation_pins" USING btree ("user_id","assignment_id") WHERE "grant_navigation_pins"."assignment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "grant_navigation_pins_user_position_idx" ON "grant_navigation_pins" USING btree ("user_id","position","id");--> statement-breakpoint
CREATE INDEX "access_request_limits_expiry_idx" ON "access_request_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "access_requests_reviewed_by_idx" ON "access_requests" USING btree ("reviewed_by");--> statement-breakpoint
CREATE INDEX "demo_entry_limits_expiry_idx" ON "demo_entry_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "organizations_standard_name_idx" ON "organizations" USING btree ("name","id") WHERE "organizations"."kind" = 'standard';--> statement-breakpoint
CREATE INDEX "organizations_demo_expiry_idx" ON "organizations" USING btree ("demo_expires_at") WHERE "organizations"."kind" = 'demo';--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_owner_key" ON "memberships" USING btree ("organization_id") WHERE "memberships"."administration" = 'owner';--> statement-breakpoint
CREATE INDEX "memberships_user_id_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "memberships_organization_id_idx" ON "memberships" USING btree ("organization_id","id");--> statement-breakpoint
CREATE INDEX "organization_invitations_dispatch_idx" ON "organization_invitations" USING btree ("id") WHERE "organization_invitations"."dispatch_ciphertext" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "organization_invitations_organization_idx" ON "organization_invitations" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "organization_invitations_invited_by_idx" ON "organization_invitations" USING btree ("invited_by");--> statement-breakpoint
CREATE INDEX "organization_invitations_accepted_by_idx" ON "organization_invitations" USING btree ("accepted_by");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_invitations_pending_key" ON "organization_invitations" USING btree ("organization_id","email") WHERE "organization_invitations"."revoked_at" IS NULL AND "organization_invitations"."accepted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_invitations_provisioning_key" ON "organization_invitations" USING btree ("organization_id") WHERE "organization_invitations"."purpose" = 'provisioning' AND "organization_invitations"."revoked_at" IS NULL AND "organization_invitations"."accepted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "recommendation_versions_material_idx" ON "recommendation_versions" USING btree ("case_id","material_version");--> statement-breakpoint
CREATE INDEX "recommendation_versions_actor_user_idx" ON "recommendation_versions" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "review_assignments_case_idx" ON "review_assignments" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "review_assignments_membership_idx" ON "review_assignments" USING btree ("organization_id","membership_id");--> statement-breakpoint
CREATE INDEX "review_assignments_manager_idx" ON "review_assignments" USING btree ("manager_user_id");--> statement-breakpoint
CREATE INDEX "review_assignments_assessment_idx" ON "review_assignments" USING btree ("case_id","assessment_id");--> statement-breakpoint
CREATE INDEX "review_assignments_reviewer" ON "review_assignments" USING btree ("reviewer_user_id");--> statement-breakpoint
CREATE INDEX "review_assignments_email" ON "review_assignments" USING btree ("email");--> statement-breakpoint
CREATE INDEX "reviewer_messages_delivery_manager" ON "reviewer_messages" USING btree ("delivery_manager_user_id","assignment_id");--> statement-breakpoint
CREATE INDEX "reviewer_messages_assignment" ON "reviewer_messages" USING btree ("assignment_id","kind","created_at","id");--> statement-breakpoint
CREATE INDEX "reviewer_messages_kind_time_idx" ON "reviewer_messages" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "assessment_versions_case_idx" ON "assessment_versions" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "assessment_versions_round_idx" ON "assessment_versions" USING btree ("organization_id","criteria_round_id","case_id");--> statement-breakpoint
CREATE INDEX "assessment_versions_material_idx" ON "assessment_versions" USING btree ("case_id","material_version");--> statement-breakpoint
CREATE INDEX "assessment_versions_criteria_idx" ON "assessment_versions" USING btree ("criteria_round_id","criteria_version");--> statement-breakpoint
CREATE INDEX "assessments_case_idx" ON "assessments" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "assessments_contact_idx" ON "assessments" USING btree ("organization_id","contact_id");--> statement-breakpoint
CREATE INDEX "assessments_author_user_idx" ON "assessments" USING btree ("author_user_id");--> statement-breakpoint
CREATE INDEX "assessments_previous_idx" ON "assessments" USING btree ("case_id","previous_id");--> statement-breakpoint
CREATE UNIQUE INDEX "assessments_previous_key" ON "assessments" USING btree ("case_id","previous_id") WHERE "assessments"."previous_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "review_requests_round_idx" ON "review_requests" USING btree ("organization_id","criteria_round_id","case_id");--> statement-breakpoint
CREATE INDEX "review_requests_case_idx" ON "review_requests" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "review_requests_contact_idx" ON "review_requests" USING btree ("organization_id","contact_id");--> statement-breakpoint
CREATE INDEX "review_requests_material_idx" ON "review_requests" USING btree ("case_id","material_version");--> statement-breakpoint
CREATE INDEX "review_requests_criteria_idx" ON "review_requests" USING btree ("criteria_round_id","criteria_version");--> statement-breakpoint
CREATE INDEX "funding_rounds_manager_user_idx" ON "funding_rounds" USING btree ("manager_user_id");--> statement-breakpoint
CREATE INDEX "funding_rounds_criteria_version_idx" ON "funding_rounds" USING btree ("id","criteria_version");--> statement-breakpoint
CREATE INDEX "guest_sessions_expiry_idx" ON "guest_sessions" USING btree ("expires_at","user_id");--> statement-breakpoint
CREATE INDEX "guest_sessions_user_idx" ON "guest_sessions" USING btree ("user_id","expires_at");--> statement-breakpoint
ALTER TABLE audit_events ADD CONSTRAINT audit_events_organization_fk FOREIGN KEY (organization_id) REFERENCES organizations(id);
--> statement-breakpoint
-- Current pointers are checked at commit so a root and its first version can be inserted together.
ALTER TABLE application_cases ADD CONSTRAINT application_cases_current_material_fk
  FOREIGN KEY (id, material_version) REFERENCES material_versions(case_id, version) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE funding_rounds ADD CONSTRAINT funding_rounds_current_criteria_fk
  FOREIGN KEY (id, criteria_version) REFERENCES criteria_versions(round_id, version) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE assessments ADD CONSTRAINT assessments_previous_fk
  FOREIGN KEY (case_id, previous_id) REFERENCES assessments(case_id, id);
CREATE UNIQUE INDEX "review_requests_outstanding_key" ON "review_requests" USING btree ("case_id","contact_id") WHERE "review_requests"."status" = 'outstanding';
--> statement-breakpoint
-- Only the inserting transaction can see a recording marker. Its deferred trigger removes it
-- before commit. No transaction identifier survives to collide after wraparound or restore.
-- A version's tuple location is stable for the transaction: its parent is immutable and the
-- insert holds a relation lock that prevents rewrites. Application roles have no table grants.
CREATE UNLOGGED TABLE version_recordings (
  parent_table oid NOT NULL,
  parent_row tid NOT NULL,
  CONSTRAINT version_recordings_parent_table_parent_row_pk PRIMARY KEY (parent_table, parent_row)
);
ALTER TABLE version_recordings ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION merit_begin_version_recording() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.version_recordings VALUES (TG_RELID, NEW.ctid);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION merit_begin_version_recording() FROM PUBLIC;
CREATE FUNCTION merit_finish_version_recording() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.version_recordings WHERE parent_table = NEW.parent_table AND parent_row = NEW.parent_row;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION merit_finish_version_recording() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER finish_recording AFTER INSERT ON version_recordings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION merit_finish_version_recording();
CREATE FUNCTION merit_version_is_recording(parent oid, row_location tid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.version_recordings WHERE parent_table = parent AND parent_row = row_location)
$$;
REVOKE ALL ON FUNCTION merit_version_is_recording(oid, tid) FROM PUBLIC;
CREATE TRIGGER begin_recording AFTER INSERT ON criteria_versions FOR EACH ROW EXECUTE FUNCTION merit_begin_version_recording();
CREATE TRIGGER begin_recording AFTER INSERT ON material_versions FOR EACH ROW EXECUTE FUNCTION merit_begin_version_recording();
CREATE TRIGGER begin_recording AFTER INSERT ON assessment_versions FOR EACH ROW EXECUTE FUNCTION merit_begin_version_recording();
CREATE TRIGGER begin_recording AFTER INSERT ON ai_reviews FOR EACH ROW EXECUTE FUNCTION merit_begin_version_recording();
--> statement-breakpoint
CREATE FUNCTION grantmaking_preserve_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  owner_exists boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'criteria_version_items' THEN
      SELECT public.merit_version_is_recording(tableoid, ctid) INTO owner_exists FROM public.criteria_versions
        WHERE round_id = NEW.round_id AND version = NEW.version;
    ELSIF TG_TABLE_NAME IN ('material_version_answers', 'material_version_evidence') THEN
      SELECT public.merit_version_is_recording(tableoid, ctid) INTO owner_exists FROM public.material_versions
        WHERE case_id = NEW.case_id AND version = NEW.material_version;
    ELSIF TG_TABLE_NAME = 'assessment_version_observations' THEN
      SELECT public.merit_version_is_recording(tableoid, ctid) INTO owner_exists FROM public.assessment_versions
        WHERE case_id = NEW.case_id AND assessment_id = NEW.assessment_id AND version = NEW.version;
    END IF;
    IF owner_exists IS NOT TRUE THEN
      RAISE EXCEPTION 'Recorded grantmaking versions cannot be changed while their owner exists' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME IN ('criteria_versions', 'criteria_version_items') THEN
      SELECT EXISTS (SELECT 1 FROM public.funding_rounds WHERE id = OLD.round_id) INTO owner_exists;
    ELSE
      SELECT EXISTS (SELECT 1 FROM public.application_cases WHERE id = OLD.case_id) INTO owner_exists;
    END IF;
    IF NOT owner_exists THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'Recorded grantmaking versions cannot be changed while their owner exists' USING ERRCODE = '23514';
END $$;
--> statement-breakpoint
-- Check the child insert after the parent insert has registered its row, including when a
-- writable CTE passes the new parent to its children in the same statement.
CREATE TRIGGER material_versions_immutable BEFORE UPDATE OR DELETE ON material_versions FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER material_version_answers_recording AFTER INSERT ON material_version_answers FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER material_version_answers_immutable BEFORE UPDATE OR DELETE ON material_version_answers FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER material_version_evidence_recording AFTER INSERT ON material_version_evidence FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER material_version_evidence_immutable BEFORE UPDATE OR DELETE ON material_version_evidence FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER criteria_versions_immutable BEFORE UPDATE OR DELETE ON criteria_versions FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER criteria_version_items_recording AFTER INSERT ON criteria_version_items FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER criteria_version_items_immutable BEFORE UPDATE OR DELETE ON criteria_version_items FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER assessment_versions_immutable BEFORE UPDATE OR DELETE ON assessment_versions FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER assessment_version_observations_recording AFTER INSERT ON assessment_version_observations FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER assessment_version_observations_immutable BEFORE UPDATE OR DELETE ON assessment_version_observations FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER recommendation_versions_immutable BEFORE UPDATE OR DELETE ON recommendation_versions FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER committee_decision_versions_immutable BEFORE UPDATE OR DELETE ON committee_decision_versions FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
CREATE TRIGGER decision_condition_confirmations_immutable BEFORE UPDATE OR DELETE
  ON decision_condition_confirmations FOR EACH ROW EXECUTE FUNCTION grantmaking_preserve_version();
--> statement-breakpoint
CREATE FUNCTION preserve_assessment_author() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.author_user_id IS DISTINCT FROM OLD.author_user_id THEN RAISE EXCEPTION 'Assessment authorship is immutable'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER assessments_author_immutable BEFORE UPDATE ON assessments FOR EACH ROW EXECUTE FUNCTION preserve_assessment_author();
--> statement-breakpoint
CREATE FUNCTION preserve_contact_public_id() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.public_id IS DISTINCT FROM OLD.public_id THEN RAISE EXCEPTION 'Contact public IDs are immutable'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER contacts_public_id_immutable BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION preserve_contact_public_id();
--> statement-breakpoint
CREATE FUNCTION audit_preserve_event() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM public.organizations
    WHERE id = OLD.organization_id AND kind = 'demo'
      AND demo_expires_at <= pg_catalog.statement_timestamp()
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Recorded audit events cannot be changed; only expired demo cleanup may delete them'
    USING ERRCODE = '23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_preserve_event();
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
--> statement-breakpoint
-- unaccent is only STABLE, so indexes need this IMMUTABLE wrapper. Every search comparison
-- (stored text, typed words) goes through it so both sides are folded the same way.
-- Lowercase first so characters with the same lowercase form also fold the same way.
CREATE FUNCTION merit_search_normalize(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  RETURN pg_catalog.lower(public.unaccent('public.unaccent'::regdictionary, pg_catalog.lower(value)));
--> statement-breakpoint
CREATE INDEX funding_rounds_title_search_idx ON funding_rounds
  USING gin (merit_search_normalize(title) public.gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX application_cases_search_idx ON application_cases
  USING gin (merit_search_normalize(search_title || ' ' || search_applicant) public.gin_trgm_ops);
--> statement-breakpoint
-- Request context is supplied by trusted server code and lives only in its transaction.
CREATE FUNCTION merit_scope() RETURNS jsonb LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp AS $$
  SELECT nullif(pg_catalog.current_setting('merit.scope', true), '')::jsonb
$$;
--> statement-breakpoint
CREATE FUNCTION merit_workspace_active(kind text, expires_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp AS $$
  SELECT kind = 'standard' OR expires_at > pg_catalog.statement_timestamp()
$$;
--> statement-breakpoint
-- The migration owner can read the membership directory without recursively invoking
-- its policies. These functions expose only IDs for the current transaction.
CREATE FUNCTION merit_workspace_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id FROM public.organizations o
  JOIN public.memberships m ON m.organization_id = o.id
  JOIN public.app_users u ON u.id = m.user_id
  CROSS JOIN (SELECT public.merit_scope() AS scope) ctx
  WHERE u.id = scope->>'userId' AND u.active
    AND public.merit_workspace_active(o.kind, o.demo_expires_at)
    AND CASE scope->>'kind'
      WHEN 'workspace' THEN o.slug = scope->>'slug'
      WHEN 'discovery' THEN true
      WHEN 'assignment' THEN o.id = (
        SELECT a.organization_id FROM public.review_assignments a
        WHERE a.id = (scope->>'assignmentId')::uuid
          AND (
            (a.manager_user_id = scope->>'userId' AND m.role = 'program_manager')
            OR (m.role = 'program_manager' AND EXISTS (
              SELECT 1 FROM public.reviewer_messages msg
              WHERE msg.assignment_id = a.id AND msg.delivery_manager_user_id = m.user_id
            ))
            OR EXISTS (
              SELECT 1 FROM public.memberships am
              WHERE am.id = a.membership_id
                AND am.organization_id = a.organization_id
                AND am.user_id = scope->>'userId'
                AND am.role IN ('reviewer', 'program_manager')
                AND a.access_revoked_at IS NULL
                AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = scope->>'userId')
            )
          )
      )
      ELSE false END
$$;
--> statement-breakpoint
-- Resolve the current role and administration without recursing into membership RLS.
CREATE FUNCTION merit_workspace_membership()
RETURNS TABLE (organization_id text, role text, administration text)
LANGUAGE sql STABLE ROWS 1 SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT m.organization_id, m.role, m.administration FROM public.memberships m
  WHERE (SELECT public.merit_scope()->>'kind') = 'workspace'
    AND m.user_id = (SELECT public.merit_scope()->>'userId')
    AND m.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
-- Provisioning, invitation acceptance and demo bootstrap operate on organization
-- metadata before the recipient has ordinary workspace access. Demo bootstrap
-- requires an active account. Invitation rows stay visible after expiry or
-- revocation so the bearer can be told why the token cannot be used.
-- Provisioning sees a new id, or an existing standard organization. A demo
-- workspace with the same id stays hidden so creation can report the address
-- as taken.
CREATE FUNCTION merit_onboarding_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH ctx AS (SELECT public.merit_scope() AS scope)
  SELECT scope->>'organizationId' FROM ctx
    WHERE scope->>'kind' = 'provision'
      AND NOT EXISTS (
        SELECT 1 FROM public.organizations o
        WHERE o.id = scope->>'organizationId'
          AND o.kind IS DISTINCT FROM 'standard'
      )
  UNION ALL SELECT i.organization_id FROM public.organization_invitations i, ctx
    WHERE scope->>'kind' = 'invitation' AND i.token_hash = scope->>'tokenHash'
  UNION ALL SELECT scope->>'newId' FROM ctx
    WHERE scope->>'kind' = 'demo' AND scope->>'newId' IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.app_users u WHERE u.id = scope->>'userId' AND u.active
      )
  UNION ALL SELECT o.id FROM public.organizations o
    JOIN public.memberships m ON m.organization_id = o.id
    JOIN public.app_users u ON u.id = m.user_id, ctx
    WHERE scope->>'kind' = 'demo' AND o.kind = 'demo' AND m.user_id = scope->>'userId' AND u.active
$$;
--> statement-breakpoint
-- An assignment scope exposes one assignment. Write policies can also look up the
-- actor's own assignments in a workspace, including inside Assistant transactions.
CREATE FUNCTION merit_assignment_context(include_workspace boolean DEFAULT false)
RETURNS TABLE (
  assignment_id uuid,
  case_id text,
  round_id text,
  request_id uuid,
  material_version integer,
  criteria_version integer,
  assignee boolean,
  evidence boolean,
  active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id, a.case_id, c.round_id, a.request_id, r.material_version, r.criteria_version, member.assignee,
    member.assignee AND a.status IN ('accepted', 'submitted'),
    member.assignee AND a.status IN ('invited', 'accepted', 'submitted')
  FROM public.review_assignments a
  JOIN public.application_cases c ON c.id = a.case_id AND c.organization_id = a.organization_id
  JOIN public.review_requests r ON r.case_id = a.case_id AND r.id = a.request_id
  CROSS JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.id = a.membership_id
        AND m.organization_id = a.organization_id
        AND m.role IN ('reviewer', 'program_manager')
        AND a.access_revoked_at IS NULL
        AND m.user_id = public.merit_scope()->>'userId'
        AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = public.merit_scope()->>'userId')
    ) AS assignee
  ) member
  WHERE (
      ((SELECT public.merit_scope()->>'kind') = 'assignment'
        AND a.id = (SELECT (public.merit_scope()->>'assignmentId')::uuid))
      OR (include_workspace AND (SELECT public.merit_scope()->>'kind') = 'workspace'
        AND member.assignee)
    )
    AND a.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
-- An invitation or ended assignment displays the pinned title and applicant. A reviewer
-- can see whether the current criteria changed without receiving their unassigned text.
CREATE FUNCTION merit_assignment_summary()
RETURNS TABLE (assignment_id uuid, title text, applicant text, criteria_changed boolean)
LANGUAGE sql STABLE ROWS 1 SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ctx.assignment_id, mv.title, mv.applicant_organization,
    CASE WHEN ctx.evidence AND ctx.criteria_version <> f.criteria_version THEN
      ARRAY(SELECT ARRAY[i.title, coalesce(i.description, '')] FROM public.criteria_version_items i
            WHERE i.round_id = f.id AND i.version = ctx.criteria_version ORDER BY i.position)
      <> ARRAY(SELECT ARRAY[i.title, coalesce(i.description, '')] FROM public.criteria_version_items i
               WHERE i.round_id = f.id AND i.version = f.criteria_version ORDER BY i.position)
    END
  FROM public.merit_assignment_context() ctx
  JOIN public.material_versions mv ON mv.case_id = ctx.case_id AND mv.version = ctx.material_version
  JOIN public.funding_rounds f ON f.id = ctx.round_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.merit_assignment_summary() FROM PUBLIC;
--> statement-breakpoint
-- Assignments whose membership the scoped user holds. Managers are not included:
-- they create the empty draft, and they cannot read its content afterwards.
CREATE FUNCTION merit_reviewer_assignment_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id FROM public.review_assignments a
  JOIN public.memberships m ON m.id = a.membership_id AND m.organization_id = a.organization_id
  WHERE (public.merit_scope()->>'kind') IN ('workspace', 'assignment')
    AND (
      (public.merit_scope()->>'kind') = 'workspace'
      OR a.id = (public.merit_scope()->>'assignmentId')::uuid
    )
    AND m.user_id = public.merit_scope()->>'userId'
    AND m.role IN ('reviewer', 'program_manager')
    AND a.access_revoked_at IS NULL
    AND a.status IN ('accepted', 'submitted')
    AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = public.merit_scope()->>'userId')
    AND a.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
CREATE FUNCTION merit_managed_assignment_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id FROM public.review_assignments a
  WHERE (public.merit_scope()->>'kind') = 'workspace'
    AND a.manager_user_id = public.merit_scope()->>'userId'
    AND a.status = 'invited'
    AND a.organization_id IN (SELECT organization_id FROM public.merit_workspace_membership()
                              WHERE role = 'program_manager')
$$;
--> statement-breakpoint
-- Policy expressions are permission-checked on every branch. A role that only
-- locks a membership must not need SELECT on organization_invitations.
CREATE FUNCTION merit_live_invitation(target_organization_id text, target_role text,
  target_administration text, target_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_invitations i
    WHERE i.token_hash = public.merit_scope()->>'tokenHash'
      AND i.organization_id = target_organization_id
      AND i.role = target_role
      AND i.administration = target_administration
      AND i.email = target_email
      AND i.revoked_at IS NULL
      AND i.accepted_at IS NULL
      AND i.expires_at > statement_timestamp()
  )
$$;
--> statement-breakpoint
-- Child policies follow their indexed parent keys. Reads in discovery may span
-- active memberships; writes to grant data always require a single workspace.
DO $policies$
DECLARE
  entry record;
  write_predicate text;
BEGIN
  FOR entry IN SELECT * FROM (VALUES
    ('organization_id IN (SELECT merit_workspace_ids())', 'organization_id', ARRAY[
      'application_cases', 'application_creation_receipts', 'audit_events', 'contacts',
      'funding_rounds', 'round_creation_receipts', 'review_assignments',
      'assessment_versions', 'assessments', 'review_requests']),
    ('EXISTS (SELECT 1 FROM application_cases parent WHERE parent.id = case_id)',
      '(SELECT parent.organization_id FROM application_cases parent WHERE parent.id = case_id)', ARRAY[
      'material_draft_answers', 'material_drafts', 'material_version_answers',
      'material_version_evidence', 'material_versions', 'recommendation_versions',
      'committee_decision_versions', 'assessment_version_observations', 'review_states']),
    ('EXISTS (SELECT 1 FROM funding_rounds parent WHERE parent.id = round_id)',
      '(SELECT parent.organization_id FROM funding_rounds parent WHERE parent.id = round_id)', ARRAY[
      'criteria_version_items', 'criteria_versions']),
    ('EXISTS (SELECT 1 FROM review_assignments parent WHERE parent.id = assignment_id)',
      '(SELECT parent.organization_id FROM review_assignments parent WHERE parent.id = assignment_id)', ARRAY[
      'reviewer_command_receipts', 'reviewer_messages'])
  ) AS groups(read_predicate, organization, tables) CROSS JOIN LATERAL unnest(tables) AS relation(name)
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', entry.name);
    EXECUTE format('CREATE POLICY workspace_read ON %I FOR SELECT USING
      ((SELECT merit_scope()->>''kind'') IS DISTINCT FROM ''assignment'' AND %s)', entry.name, entry.read_predicate);
    write_predicate := format('%s IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = ''program_manager'')',
                              entry.organization);
    EXECUTE format('CREATE POLICY workspace_insert ON %I FOR INSERT WITH CHECK (%s)', entry.name, write_predicate);
    EXECUTE format('CREATE POLICY workspace_update ON %I FOR UPDATE USING (%s) WITH CHECK (%s)',
                   entry.name, write_predicate, write_predicate);
    EXECUTE format('CREATE POLICY workspace_delete ON %I FOR DELETE USING (%s)', entry.name, write_predicate);
  END LOOP;
END $policies$;
--> statement-breakpoint
ALTER TABLE reviewer_drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reviewer_draft_observations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reviewer_draft_read ON reviewer_drafts FOR SELECT USING (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_draft_update ON reviewer_drafts FOR UPDATE USING (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_draft_insert ON reviewer_drafts FOR INSERT WITH CHECK (
  assignment_id IN (SELECT merit_managed_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_observation_read ON reviewer_draft_observations FOR SELECT USING (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_observation_update ON reviewer_draft_observations FOR UPDATE USING (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_observation_delete ON reviewer_draft_observations FOR DELETE USING (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
);
--> statement-breakpoint
CREATE POLICY reviewer_observation_insert ON reviewer_draft_observations FOR INSERT WITH CHECK (
  assignment_id IN (SELECT merit_reviewer_assignment_ids())
  OR assignment_id IN (SELECT merit_managed_assignment_ids())
);
--> statement-breakpoint
-- Row locks check UPDATE's USING clause. An actual update must also satisfy WITH CHECK.
CREATE POLICY assignment_read ON application_cases FOR SELECT USING (
  id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_lock ON application_cases FOR UPDATE USING (
  id IN (SELECT case_id FROM merit_assignment_context(true) WHERE assignee)
) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY assignment_read ON funding_rounds FOR SELECT USING (
  id IN (SELECT round_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_lock ON funding_rounds FOR UPDATE USING (
  id IN (SELECT round_id FROM merit_assignment_context(true) WHERE assignee)
) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_assignments FOR SELECT USING (
  id IN (SELECT assignment_id FROM merit_assignment_context())
);
--> statement-breakpoint
-- A retry must be able to lock a terminal assignment and find its receipt.
CREATE POLICY assignment_lock ON review_assignments FOR UPDATE USING (
  id IN (SELECT assignment_id FROM merit_assignment_context(true) WHERE assignee)
) WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_assignments FOR UPDATE USING (
  id IN (SELECT assignment_id FROM merit_assignment_context(true) WHERE active)
) WITH CHECK (
  id IN (SELECT assignment_id FROM merit_assignment_context(true) WHERE active)
  AND reviewer_user_id = (SELECT merit_scope()->>'userId')
  AND status IN ('accepted', 'submitted', 'declined', 'conflict')
);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_requests FOR SELECT USING (
  (case_id, id) IN (SELECT case_id, request_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_requests FOR UPDATE USING (
  (case_id, id) IN (SELECT case_id, request_id FROM merit_assignment_context(true) WHERE active)
) WITH CHECK (
  closed_by_user_id = (SELECT merit_scope()->>'userId')
  AND (case_id, id) IN (
    SELECT ctx.case_id, ctx.request_id FROM merit_assignment_context(true) ctx
    WHERE ctx.active AND (review_requests.status = 'cancelled'
      OR (review_requests.status = 'received' AND ctx.evidence))
  )
);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_states FOR SELECT USING (
  case_id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON review_states FOR INSERT WITH CHECK (
  case_id IN (SELECT case_id FROM merit_assignment_context(true) WHERE active)
);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_states FOR UPDATE USING (
  case_id IN (SELECT case_id FROM merit_assignment_context(true) WHERE active)
) WITH CHECK (
  case_id IN (SELECT case_id FROM merit_assignment_context(true) WHERE active)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessments FOR SELECT USING (
  (case_id, id) IN (SELECT case_id, assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessments FOR INSERT WITH CHECK (
  (case_id, id, request_id) IN (
    SELECT case_id, assignment_id, request_id FROM merit_assignment_context(true) WHERE evidence
  )
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessment_versions FOR SELECT USING (
  (case_id, assessment_id) IN (SELECT case_id, assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessment_versions FOR INSERT WITH CHECK (
  (case_id, assessment_id) IN (SELECT case_id, assignment_id FROM merit_assignment_context(true) WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessment_version_observations FOR SELECT USING (
  (case_id, assessment_id) IN (SELECT case_id, assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessment_version_observations FOR INSERT WITH CHECK (
  (case_id, assessment_id) IN (SELECT case_id, assignment_id FROM merit_assignment_context(true) WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_versions FOR SELECT USING (
  (case_id, version) IN (SELECT case_id, material_version FROM merit_assignment_context() WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_version_answers FOR SELECT USING (
  (case_id, material_version) IN (SELECT case_id, material_version FROM merit_assignment_context() WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_version_evidence FOR SELECT USING (
  (case_id, material_version) IN (SELECT case_id, material_version FROM merit_assignment_context() WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON criteria_versions FOR SELECT USING (
  (round_id, version) IN (SELECT round_id, criteria_version FROM merit_assignment_context() WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON criteria_version_items FOR SELECT USING (
  (round_id, version) IN (SELECT round_id, criteria_version FROM merit_assignment_context() WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON reviewer_messages FOR SELECT USING (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON reviewer_messages FOR INSERT WITH CHECK (
  kind = 'submission'
  AND assignment_id IN (SELECT assignment_id FROM merit_assignment_context(true) WHERE evidence)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON reviewer_command_receipts FOR SELECT USING (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON reviewer_command_receipts FOR INSERT WITH CHECK (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context(true) WHERE active)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON audit_events FOR INSERT WITH CHECK (
  organization_id IN (SELECT merit_workspace_ids())
  AND actor_user_id = (SELECT merit_scope()->>'userId')
  AND (case_id, assignment_id, round_id) IN (
    SELECT case_id, assignment_id::text, round_id FROM merit_assignment_context(true) WHERE active
  )
  AND target_type IN ('review_assignment', 'assessment')
);
--> statement-breakpoint
-- Team administration can end a member's assignments when ending their membership
-- authority. This is separate from the manager's general review write policies.
CREATE POLICY administrator_end_assignment ON review_assignments FOR UPDATE USING (
  access_revoked_at IS NULL
  AND EXISTS (
    SELECT 1 FROM merit_workspace_membership() actor
    JOIN memberships member ON member.organization_id = actor.organization_id
    WHERE member.id = review_assignments.membership_id
      AND member.organization_id = review_assignments.organization_id
      AND (
        actor.administration = 'owner'
        OR (actor.administration = 'administrator'
          AND (member.administration = 'none' OR member.user_id = (SELECT merit_scope()->>'userId')))
      )
  )
) WITH CHECK (
  (status = 'cancelled' OR access_revoked_at IS NOT NULL)
  AND organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                          WHERE administration IN ('administrator', 'owner'))
);
CREATE POLICY administrator_cancel_request ON review_requests FOR UPDATE USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration IN ('administrator', 'owner'))
  AND (case_id, id) IN (SELECT a.case_id, a.request_id FROM review_assignments a
                        WHERE a.status = 'cancelled' AND a.assessment_id IS NULL)
) WITH CHECK (
  status = 'cancelled'
  AND organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                          WHERE administration IN ('administrator', 'owner'))
  AND (case_id, id) IN (SELECT a.case_id, a.request_id FROM review_assignments a
                        WHERE a.status = 'cancelled' AND a.assessment_id IS NULL)
);
CREATE POLICY administrator_insert_review_state ON review_states FOR INSERT WITH CHECK (
  case_id IN (
    SELECT a.case_id FROM review_assignments a
    WHERE a.status = 'cancelled' AND a.assessment_id IS NULL
      AND a.organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                                 WHERE administration IN ('administrator', 'owner'))
  )
);
CREATE POLICY administrator_update_review_state ON review_states FOR UPDATE USING (
  case_id IN (
    SELECT a.case_id FROM review_assignments a
    WHERE a.status = 'cancelled' AND a.assessment_id IS NULL
      AND a.organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                                 WHERE administration IN ('administrator', 'owner'))
  )
);
CREATE POLICY administrator_record_event ON audit_events FOR INSERT WITH CHECK (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration IN ('administrator', 'owner'))
  AND actor_user_id = (SELECT merit_scope()->>'userId')
  AND action IN ('assistant_consent.granted', 'assistant_consent.revoked',
                 'team_invitation.issued', 'team_invitation.replaced', 'team_invitation.revoked',
                 'membership.access_changed', 'membership.removed', 'review_assignment.access_ended')
);
--> statement-breakpoint
ALTER TABLE decision_condition_confirmations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_read ON decision_condition_confirmations FOR SELECT USING (
  (SELECT merit_scope()->>'kind') IS DISTINCT FROM 'assignment'
  AND EXISTS (SELECT 1 FROM application_cases parent WHERE parent.id = case_id)
);
--> statement-breakpoint
CREATE POLICY workspace_write ON decision_condition_confirmations FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM application_cases parent WHERE parent.id = case_id
    AND parent.organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                                   WHERE role = 'program_manager'))
);
--> statement-breakpoint
ALTER TABLE application_pdfs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_read ON application_pdfs FOR SELECT USING (
  (SELECT merit_scope()->>'kind') IS DISTINCT FROM 'assignment'
  AND organization_id IN (SELECT merit_workspace_ids())
);
--> statement-breakpoint
CREATE POLICY workspace_insert ON application_pdfs FOR INSERT WITH CHECK (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = 'program_manager')
);
CREATE POLICY workspace_update ON application_pdfs FOR UPDATE USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = 'program_manager')
) WITH CHECK (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = 'program_manager')
);
CREATE POLICY workspace_delete ON application_pdfs FOR DELETE USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = 'program_manager')
);
--> statement-breakpoint
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_read ON organizations FOR SELECT USING (
  (
    id IN (SELECT merit_workspace_ids())
    AND (SELECT merit_scope()->>'kind') <> 'discovery'
  )
  OR id IN (SELECT merit_onboarding_ids())
);
CREATE POLICY organization_update ON organizations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') IN ('provision', 'demo')
  AND id IN (SELECT merit_onboarding_ids())
);
-- Workspace operations and invitation acceptance lock the organization.
CREATE POLICY workspace_lock ON organizations FOR UPDATE USING (
  id IN (SELECT organization_id FROM merit_workspace_membership())
) WITH CHECK (false);
CREATE POLICY invitation_lock ON organizations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND id IN (SELECT merit_onboarding_ids())
) WITH CHECK (false);
CREATE POLICY assignment_lock ON organizations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'assignment' AND id IN (SELECT merit_workspace_ids())
  AND EXISTS (SELECT 1 FROM merit_assignment_context() WHERE assignee)
) WITH CHECK (false);
-- Inserts check the proposed row, not the hidden one. A retried id that already
-- belongs to a demo must pass this check and then conflict, so creation can
-- report the address as taken instead of a row-security error.
CREATE POLICY organization_insert ON organizations FOR INSERT WITH CHECK (
  (
    (SELECT merit_scope()->>'kind') = 'provision'
    AND id = (SELECT merit_scope()->>'organizationId')
    AND kind = 'standard'
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'demo'
    AND id = (SELECT merit_scope()->>'newId')
    AND kind = 'demo'
    AND EXISTS (
      SELECT 1 FROM app_users u
      WHERE u.id = (SELECT merit_scope()->>'userId') AND u.active
    )
  )
);
CREATE POLICY discovery ON organizations FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'discovery' AND id IN (SELECT merit_workspace_ids()));
CREATE POLICY operator_directory ON organizations FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'organization_directory' AND kind = 'standard');
--> statement-breakpoint
-- Provisioning can create only a standard organization, and demo bootstrap only a demo.
-- The trigger runs before the row-security check, so a mismatched kind is a check
-- failure rather than a hidden-row error.
CREATE FUNCTION preserve_organization_kind() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  scope_kind text := public.merit_scope()->>'kind';
BEGIN
  IF scope_kind = 'provision' AND NEW.kind IS DISTINCT FROM 'standard' THEN
    RAISE EXCEPTION 'Provisioning can create only standard organizations' USING ERRCODE = '23514';
  END IF;
  IF scope_kind = 'demo' AND NEW.kind IS DISTINCT FROM 'demo' THEN
    RAISE EXCEPTION 'Demo bootstrap can create only demo organizations' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER organizations_kind_matches_scope
  BEFORE INSERT ON organizations
  FOR EACH ROW EXECUTE FUNCTION preserve_organization_kind();
--> statement-breakpoint
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_read ON memberships FOR SELECT USING (
  (
    organization_id IN (SELECT merit_workspace_ids())
    AND (SELECT merit_scope()->>'kind') <> 'discovery'
  )
  OR organization_id IN (SELECT merit_onboarding_ids())
);
-- Acceptance inserts the invitee's membership. It does not update one, so a live
-- token has no membership update policy. The read policy still shows an existing
-- membership, which is how acceptance reports a conflict.
CREATE POLICY membership_actor_lock ON memberships FOR UPDATE USING (
  user_id = (SELECT merit_scope()->>'userId')
  AND organization_id IN (SELECT organization_id FROM merit_workspace_membership())
) WITH CHECK (false);
CREATE POLICY membership_owner_update ON memberships FOR UPDATE USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration = 'owner')
) WITH CHECK (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration = 'owner')
  AND (administration = 'owner') = (user_id = (SELECT merit_scope()->>'userId'))
);
CREATE POLICY membership_administrator_update ON memberships FOR UPDATE USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration = 'administrator')
  AND (
    administration = 'none'
    OR (administration = 'administrator' AND user_id = (SELECT merit_scope()->>'userId'))
  )
) WITH CHECK (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration = 'administrator')
  AND (
    (administration = 'none' AND user_id <> (SELECT merit_scope()->>'userId'))
    OR (administration = 'administrator' AND user_id = (SELECT merit_scope()->>'userId'))
  )
);
CREATE POLICY membership_delete ON memberships FOR DELETE USING (
  user_id <> (SELECT merit_scope()->>'userId')
  AND administration <> 'owner'
  AND organization_id IN (
    SELECT m.organization_id FROM merit_workspace_membership() m
    WHERE m.administration = 'owner'
      OR (m.administration = 'administrator' AND memberships.administration = 'none')
  )
);
CREATE POLICY membership_insert ON memberships FOR INSERT WITH CHECK (
  (
    (SELECT merit_scope()->>'kind') = 'invitation'
    AND merit_live_invitation(organization_id, role, administration, email)
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'demo'
    AND user_id = (SELECT merit_scope()->>'userId')
    AND organization_id = (SELECT merit_scope()->>'newId')
    AND role = 'program_manager' AND administration = 'none'
    AND EXISTS (
      SELECT 1 FROM app_users u
      WHERE u.id = memberships.user_id AND u.active
    )
  )
);
CREATE POLICY discovery ON memberships FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'discovery' AND organization_id IN (SELECT merit_workspace_ids()));
CREATE POLICY operator_directory ON memberships FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'organization_directory' AND administration = 'owner');
--> statement-breakpoint
ALTER TABLE organization_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY invitation_workspace_read ON organization_invitations FOR SELECT USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership()
                      WHERE administration IN ('administrator', 'owner'))
);
CREATE POLICY invitation_workspace_insert ON organization_invitations FOR INSERT WITH CHECK (
  purpose = 'team'
  AND invited_by = (SELECT merit_scope()->>'userId')
  AND organization_id IN (
    SELECT m.organization_id FROM merit_workspace_membership() m
    JOIN organizations o ON o.id = m.organization_id AND o.kind = 'standard'
    WHERE m.administration = 'owner'
      OR (m.administration = 'administrator' AND organization_invitations.administration = 'none')
  )
);
CREATE POLICY invitation_workspace_update ON organization_invitations FOR UPDATE USING (
  purpose = 'team'
  AND organization_id IN (
    SELECT m.organization_id FROM merit_workspace_membership() m
    WHERE m.administration = 'owner'
      OR (m.administration = 'administrator' AND organization_invitations.administration = 'none')
  )
);
CREATE POLICY invitation_provision_read ON organization_invitations FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'provision'
  AND organization_id IN (SELECT merit_onboarding_ids())
);
CREATE POLICY invitation_provision_insert ON organization_invitations FOR INSERT WITH CHECK (
  (SELECT merit_scope()->>'kind') = 'provision'
  AND purpose = 'provisioning'
  AND organization_id IN (SELECT merit_onboarding_ids())
);
CREATE POLICY invitation_provision_update ON organization_invitations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'provision'
  AND purpose = 'provisioning'
  AND organization_id IN (SELECT merit_onboarding_ids())
);
CREATE POLICY invitation_token_read ON organization_invitations FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
);
CREATE POLICY invitation_token_accept ON organization_invitations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
  AND revoked_at IS NULL
  AND accepted_at IS NULL
  AND expires_at > statement_timestamp()
) WITH CHECK (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
  AND expires_at > statement_timestamp()
);
-- Permissive checks are combined across policies, so acceptance keeps its own live-token
-- check. A finished send records its outcome after the token expires and cannot accept it.
CREATE POLICY invitation_token_delivery ON organization_invitations FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
  AND revoked_at IS NULL
  AND accepted_at IS NULL
) WITH CHECK (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
  AND accepted_at IS NULL
);
CREATE POLICY operator_directory ON organization_invitations FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'organization_directory' AND purpose = 'provisioning');
--> statement-breakpoint
CREATE POLICY onboarding_event ON audit_events FOR INSERT WITH CHECK
  (organization_id IN (SELECT merit_onboarding_ids()) AND target_type IN ('organization', 'team_invitation', 'membership'));
--> statement-breakpoint
ALTER TABLE grant_navigation_pins ENABLE ROW LEVEL SECURITY;
CREATE POLICY personal_navigation ON grant_navigation_pins USING (
  (SELECT merit_scope()->>'kind') = 'discovery' AND user_id = (SELECT merit_scope()->>'userId')
  AND EXISTS (SELECT 1 FROM app_users u WHERE u.id = user_id AND u.active)
);
--> statement-breakpoint
-- A sender obtains the token from the authorized outbox read before contacting the provider.
-- Membership can change during delivery. The receipt authorizes only that message's outcome.
CREATE FUNCTION public.merit_finish_reviewer_message(message_id uuid, token uuid, outcome text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF outcome IS NULL OR outcome NOT IN ('sent', 'failed') THEN
    RAISE EXCEPTION 'Invalid reviewer delivery outcome';
  END IF;
  UPDATE public.reviewer_messages
    SET status = CASE WHEN status = 'sent' THEN 'sent' ELSE outcome END
    WHERE id = message_id AND delivery_token = token;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reviewer delivery acknowledgement did not match a message';
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.merit_finish_reviewer_message(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "assistant_consents" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scope" text DEFAULT 'merit_ai' NOT NULL,
	CONSTRAINT "assistant_consents_scope_check" CHECK ("assistant_consents"."scope" IN ('merit_ai'))
);
--> statement-breakpoint
CREATE TABLE "assistant_conversations" (
	"id" text PRIMARY KEY DEFAULT merit_public_id() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"membership_id" uuid NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"state" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_conversations_revision_check" CHECK ("assistant_conversations"."revision" >= 0),
	CONSTRAINT "assistant_conversations_status_check" CHECK ("assistant_conversations"."status" IN ('idle', 'running', 'awaiting_approval', 'completed', 'stopped', 'failed', 'unavailable')),
	CONSTRAINT "assistant_conversations_state_check" CHECK (jsonb_typeof("assistant_conversations"."state") = 'object'),
	"stopped_by_consent" boolean DEFAULT false NOT NULL,
	"model_attempt_id" text,
	"model_attempt_until" bigint,
	"model_attempt_sent" integer,
	CONSTRAINT "assistant_conversations_claim_check" CHECK (("assistant_conversations"."model_attempt_id" IS NULL) = ("assistant_conversations"."model_attempt_until" IS NULL) AND ("assistant_conversations"."model_attempt_id" IS NOT NULL OR "assistant_conversations"."model_attempt_sent" IS NULL)),
	CONSTRAINT "assistant_conversations_stop_check" CHECK (NOT "assistant_conversations"."stopped_by_consent" OR "assistant_conversations"."status" IN ('stopped','unavailable')),
	CONSTRAINT "assistant_conversations_model_sent_check" CHECK ("assistant_conversations"."model_attempt_sent" >= 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_consents" ADD CONSTRAINT "assistant_consents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_consents" ADD CONSTRAINT "assistant_consents_granted_by_app_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_consents_granted_by_idx" ON "assistant_consents" USING btree ("granted_by");--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_citations" ADD CONSTRAINT "ai_review_citations_item_fk" FOREIGN KEY ("organization_id","ai_review_id","section_ordinal","kind","item_ordinal") REFERENCES "public"."ai_review_items"("organization_id","ai_review_id","section_ordinal","kind","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_items" ADD CONSTRAINT "ai_review_items_section_fk" FOREIGN KEY ("organization_id","ai_review_id","section_ordinal") REFERENCES "public"."ai_review_sections"("organization_id","ai_review_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_questions" ADD CONSTRAINT "ai_review_questions_review_fk" FOREIGN KEY ("organization_id","ai_review_id") REFERENCES "public"."ai_reviews"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_sections" ADD CONSTRAINT "ai_review_sections_review_fk" FOREIGN KEY ("organization_id","ai_review_id") REFERENCES "public"."ai_reviews"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_runs" ADD CONSTRAINT "ai_review_runs_case_fk" FOREIGN KEY ("organization_id","round_id","case_id") REFERENCES "public"."application_cases"("organization_id","round_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_runs" ADD CONSTRAINT "ai_review_runs_material_fk" FOREIGN KEY ("case_id","application_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_runs" ADD CONSTRAINT "ai_review_runs_criteria_fk" FOREIGN KEY ("round_id","criteria_version") REFERENCES "public"."criteria_versions"("round_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reviews" ADD CONSTRAINT "ai_reviews_case_fk" FOREIGN KEY ("organization_id","round_id","case_id") REFERENCES "public"."application_cases"("organization_id","round_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reviews" ADD CONSTRAINT "ai_reviews_run_fk" FOREIGN KEY ("organization_id","run_id","case_id") REFERENCES "public"."ai_review_runs"("organization_id","run_id","case_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reviews" ADD CONSTRAINT "ai_reviews_case_id_application_version_material_versions_case_id_version_fk" FOREIGN KEY ("case_id","application_version") REFERENCES "public"."material_versions"("case_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reviews" ADD CONSTRAINT "ai_reviews_round_id_criteria_version_criteria_versions_round_id_version_fk" FOREIGN KEY ("round_id","criteria_version") REFERENCES "public"."criteria_versions"("round_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_conversations_owner_idx" ON "assistant_conversations" USING btree ("organization_id","user_id","membership_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "assistant_conversations_user_idx" ON "assistant_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "assistant_conversations_running_idx" ON "assistant_conversations" USING btree ("id") WHERE "assistant_conversations"."status" = 'running';
CREATE INDEX "assistant_conversations_user_running_idx" ON "assistant_conversations" USING btree ("user_id") WHERE "assistant_conversations"."status" = 'running';
CREATE INDEX "ai_review_citations_claim_idx" ON "ai_review_citations" USING btree ("organization_id","ai_review_id","section_ordinal","kind","item_ordinal");
CREATE INDEX "ai_review_runs_case_idx" ON "ai_review_runs" USING btree ("organization_id","case_id","recorded_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_review_runs_round_idx" ON "ai_review_runs" USING btree ("organization_id","round_id","case_id");--> statement-breakpoint
CREATE INDEX "ai_review_runs_material_idx" ON "ai_review_runs" USING btree ("case_id","application_version");--> statement-breakpoint
CREATE INDEX "ai_review_runs_criteria_idx" ON "ai_review_runs" USING btree ("round_id","criteria_version");--> statement-breakpoint
CREATE INDEX "ai_review_runs_active_idx" ON "ai_review_runs" USING btree ("organization_id","run_id") WHERE "ai_review_runs"."state" in ('queued','running');--> statement-breakpoint
CREATE INDEX "ai_review_runs_active_actor_idx" ON "ai_review_runs" USING btree ("user_id") WHERE "ai_review_runs"."state" in ('queued','running');
--> statement-breakpoint
CREATE INDEX "ai_reviews_case_idx" ON "ai_reviews" USING btree ("organization_id","case_id","recorded_at" DESC NULLS LAST);
CREATE INDEX "ai_reviews_round_idx" ON "ai_reviews" USING btree ("organization_id","round_id","case_id");--> statement-breakpoint
CREATE INDEX "ai_reviews_run_idx" ON "ai_reviews" USING btree ("organization_id","run_id","case_id");
CREATE INDEX "ai_reviews_application_idx" ON "ai_reviews" USING btree ("case_id","application_version");
CREATE INDEX "ai_reviews_criteria_idx" ON "ai_reviews" USING btree ("round_id","criteria_version");
--> statement-breakpoint
ALTER TABLE assistant_consents ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_consent_read ON assistant_consents FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'workspace' AND organization_id IN (SELECT merit_workspace_ids())
);
CREATE POLICY administrator_consent_insert ON assistant_consents FOR INSERT WITH CHECK (
  organization_id IN (
    SELECT m.organization_id FROM merit_workspace_membership() m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.administration IN ('administrator', 'owner') OR o.kind = 'demo'
  )
);
CREATE POLICY administrator_consent_delete ON assistant_consents FOR DELETE USING (
  organization_id IN (
    SELECT m.organization_id FROM merit_workspace_membership() m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.administration IN ('administrator', 'owner') OR o.kind = 'demo'
  )
);
--> statement-breakpoint
CREATE TABLE "assistant_sources" (
  "conversation_id" text NOT NULL,
  "position" integer NOT NULL,
  "source" jsonb NOT NULL,
  "citation_key" text GENERATED ALWAYS AS (source->>'key') STORED NOT NULL,
  CONSTRAINT "assistant_sources_conversation_id_position_pk" PRIMARY KEY("conversation_id","position"),
  CONSTRAINT "assistant_sources_position_check" CHECK ("assistant_sources"."position" >= 0),
  CONSTRAINT "assistant_sources_citation_key_check" CHECK (length(btrim("assistant_sources"."citation_key")) > 0),
  CONSTRAINT "assistant_sources_key_idx" UNIQUE("conversation_id","citation_key")
);
--> statement-breakpoint
ALTER TABLE "assistant_sources" ADD CONSTRAINT "assistant_sources_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE assistant_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_sources ON assistant_sources USING (
  EXISTS (SELECT 1 FROM assistant_conversations c WHERE c.id = assistant_sources.conversation_id)
);
--> statement-breakpoint
CREATE TABLE "assistant_messages" (
  "conversation_id" text NOT NULL,
  "position" integer NOT NULL,
  "message" jsonb NOT NULL,
  "observation" jsonb,
  CONSTRAINT "assistant_messages_conversation_id_position_pk" PRIMARY KEY("conversation_id","position"),
  CONSTRAINT "assistant_messages_position_check" CHECK ("assistant_messages"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "assistant_messages_users_idx" ON "assistant_messages" ("conversation_id","position") WHERE "message"->>'role' = 'user';
--> statement-breakpoint
CREATE INDEX "assistant_messages_outcomes_idx" ON "assistant_messages" ("conversation_id","position") WHERE "message"->'result'->>'phase' = 'execution' OR "message"->'result' ? 'delivery';
--> statement-breakpoint
ALTER TABLE assistant_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_messages ON assistant_messages USING (
  EXISTS (SELECT 1 FROM assistant_conversations c WHERE c.id = assistant_messages.conversation_id)
);
--> statement-breakpoint
CREATE TABLE assistant_message_citations (
  conversation_id text NOT NULL,
  key text NOT NULL,
  position integer NOT NULL,
  CONSTRAINT assistant_message_citations_conversation_id_key_position_pk PRIMARY KEY (conversation_id,key,position),
  CONSTRAINT assistant_message_citations_message_fk FOREIGN KEY (conversation_id,position)
    REFERENCES assistant_messages (conversation_id,position) ON DELETE CASCADE,
  CONSTRAINT assistant_message_citations_source_fk FOREIGN KEY (conversation_id,key)
    REFERENCES assistant_sources (conversation_id,citation_key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX assistant_message_citations_message_idx ON assistant_message_citations (conversation_id,position);
--> statement-breakpoint
ALTER TABLE assistant_message_citations ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_message_citations ON assistant_message_citations USING (
  EXISTS (SELECT 1 FROM assistant_conversations c WHERE c.id = assistant_message_citations.conversation_id)
);
--> statement-breakpoint
CREATE TABLE "assistant_actions" (
	"action_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"group_position" integer NOT NULL,
	"position" integer NOT NULL,
	"status" text NOT NULL,
	"details" jsonb NOT NULL,
	"delivery" jsonb,
	"delivery_attempt" jsonb,
	CONSTRAINT "assistant_actions_conversation_id_group_position_position_pk" PRIMARY KEY("conversation_id","group_position","position"),
	CONSTRAINT "assistant_actions_status_check" CHECK ("assistant_actions"."status" IN ('waiting', 'approved', 'delivering', 'reviewing', 'succeeded', 'failed', 'stale', 'declined', 'stopped')),
	CONSTRAINT "assistant_actions_group_position_check" CHECK ("assistant_actions"."group_position" >= 0),
	CONSTRAINT "assistant_actions_position_check" CHECK ("assistant_actions"."position" >= 0),
	CONSTRAINT "assistant_actions_action_id_check" CHECK (length(btrim("assistant_actions"."action_id")) > 0),
	CONSTRAINT "assistant_actions_action_key" UNIQUE("conversation_id","action_id")
);
--> statement-breakpoint
CREATE INDEX "assistant_actions_recovery_idx" ON assistant_actions (conversation_id)
  WHERE status = 'reviewing' OR (delivery IS NOT NULL AND
    (status = 'delivering' OR (status = 'stopped' AND delivery_attempt IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "assistant_dependencies" (
	"conversation_id" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"assignment_id" uuid,
	"evidence" boolean,
	"active" boolean,
	CONSTRAINT "assistant_dependencies_conversation_id_position_pk" PRIMARY KEY("conversation_id","position"),
	CONSTRAINT "assistant_dependencies_kind_check" CHECK ("assistant_dependencies"."kind" IN ('membership', 'grants', 'reviewer', 'team', 'assignment')),
	CONSTRAINT "assistant_dependencies_assignment_check" CHECK (("assistant_dependencies"."kind" = 'assignment') = ("assistant_dependencies"."assignment_id" IS NOT NULL) AND ("assistant_dependencies"."kind" = 'assignment') = ("assistant_dependencies"."evidence" IS NOT NULL) AND ("assistant_dependencies"."active" IS NULL OR ("assistant_dependencies"."kind" = 'assignment' AND "assistant_dependencies"."active"))),
	CONSTRAINT "assistant_dependencies_position_check" CHECK ("assistant_dependencies"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assistant_dependencies" ADD CONSTRAINT "assistant_dependencies_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "assistant_dependencies_assignment_idx" ON "assistant_dependencies" USING btree ("assignment_id","conversation_id") WHERE "assistant_dependencies"."assignment_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE assistant_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_conversation ON assistant_conversations USING (
  (SELECT merit_scope()->>'kind') = 'workspace' AND organization_id IN (SELECT merit_workspace_ids())
  AND user_id = (SELECT merit_scope()->>'userId')
  AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = assistant_conversations.membership_id
    AND m.organization_id = assistant_conversations.organization_id AND m.user_id = assistant_conversations.user_id)
);
--> statement-breakpoint
-- Parent row security binds all transcript-related facts to their owner's membership lifetime.
ALTER TABLE assistant_dependencies ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_dependencies ON assistant_dependencies USING (
  EXISTS (SELECT 1 FROM assistant_conversations c WHERE c.id = assistant_dependencies.conversation_id)
);
ALTER TABLE assistant_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_actions ON assistant_actions USING (
  EXISTS (SELECT 1 FROM assistant_conversations c WHERE c.id = assistant_actions.conversation_id)
);
--> statement-breakpoint
-- Workers discover only current addresses. Reading content, approving or dispatching
-- work always requires opening a new transaction scoped to the owner and workspace.
CREATE FUNCTION merit_assistant_conversations_needing_work(batch_size integer, after_id text)
RETURNS TABLE ("userId" text, "workspaceSlug" text, id text, revision integer)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH candidates AS (
    SELECT id FROM public.assistant_conversations WHERE status = 'running' AND id > after_id
    UNION
    SELECT a.conversation_id FROM public.assistant_actions a
    JOIN public.assistant_conversations c ON c.id = a.conversation_id
    WHERE a.conversation_id > after_id AND c.status <> 'unavailable'
      AND (a.status = 'reviewing' OR (a.delivery IS NOT NULL AND
        (a.status = 'delivering' OR (a.status = 'stopped' AND a.delivery_attempt IS NOT NULL))))
      AND ((a.status = 'reviewing' AND c.status = 'stopped')
        OR a.status = 'stopped' OR (a.status = 'delivering' AND c.stopped_by_consent))
  )
  SELECT c.user_id, o.slug, c.id, c.revision FROM candidates
  JOIN public.assistant_conversations c ON c.id = candidates.id
  JOIN public.assistant_consents consent ON consent.organization_id = c.organization_id
  JOIN public.organizations o ON o.id = c.organization_id
  JOIN public.memberships m ON m.id = c.membership_id AND m.user_id = c.user_id AND m.organization_id = c.organization_id
  JOIN public.app_users u ON u.id = c.user_id
  WHERE u.active AND public.merit_workspace_active(o.kind, o.demo_expires_at)
  ORDER BY c.id LIMIT greatest(0, least(batch_size, 100))
$$;
REVOKE ALL ON FUNCTION merit_assistant_conversations_needing_work(integer, text) FROM PUBLIC;
--> statement-breakpoint
-- Invalidate at the permission transition. A later reinstatement cannot reopen old previews.
CREATE FUNCTION merit_invalidate_member_chats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  WITH targets AS MATERIALIZED (
    SELECT c.id FROM public.assistant_conversations c
    WHERE c.organization_id = OLD.organization_id AND c.user_id = OLD.user_id
      AND c.membership_id = OLD.id AND c.status <> 'unavailable'
      AND (TG_OP = 'DELETE'
        OR (NEW.role <> 'program_manager' AND EXISTS (SELECT 1 FROM public.assistant_dependencies d WHERE d.conversation_id = c.id AND d.kind = 'grants'))
        OR (NEW.role NOT IN ('program_manager','reviewer') AND EXISTS (SELECT 1 FROM public.assistant_dependencies d WHERE d.conversation_id = c.id AND d.kind = 'reviewer'))
        OR (NEW.role = 'reviewer' AND NEW.administration = 'none' AND EXISTS (SELECT 1 FROM public.assistant_dependencies d WHERE d.conversation_id = c.id AND d.kind = 'team')))
    ORDER BY c.id FOR UPDATE
  )
  UPDATE public.assistant_conversations c
  SET status = 'unavailable', revision = c.revision + 1, updated_at = clock_timestamp()
  FROM targets WHERE c.id = targets.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION merit_invalidate_member_chats() FROM PUBLIC;
CREATE TRIGGER assistant_membership_revoked AFTER UPDATE OF administration, role OR DELETE ON memberships
FOR EACH ROW EXECUTE FUNCTION merit_invalidate_member_chats();
--> statement-breakpoint
CREATE FUNCTION merit_invalidate_assignment_chats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  loses_record boolean := true;
  loses_active boolean := false;
  loses_evidence boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.membership_id = NEW.membership_id
    AND NOT (OLD.access_revoked_at IS NULL AND NEW.access_revoked_at IS NOT NULL)
    AND (OLD.reviewer_user_id IS NULL OR OLD.reviewer_user_id IS NOT DISTINCT FROM NEW.reviewer_user_id) THEN
    loses_record := false;
    loses_active := OLD.status IN ('invited','accepted','submitted') AND NEW.status NOT IN ('invited','accepted','submitted');
    loses_evidence := OLD.status IN ('accepted','submitted') AND NEW.status NOT IN ('accepted','submitted');
    IF NOT (loses_active OR loses_evidence) THEN
      RETURN NULL;
    END IF;
  END IF;
  WITH targets AS MATERIALIZED (
    SELECT c.id FROM public.assistant_conversations c
    WHERE c.organization_id = OLD.organization_id AND c.membership_id = OLD.membership_id
      AND c.status <> 'unavailable' AND EXISTS (
        SELECT 1 FROM public.assistant_dependencies d
        WHERE d.conversation_id = c.id AND d.assignment_id = OLD.id AND
          (loses_record OR (loses_active AND d.active) OR (loses_evidence AND d.evidence))
      )
    ORDER BY c.id FOR UPDATE
  )
  UPDATE public.assistant_conversations c
  SET status = 'unavailable', revision = c.revision + 1, updated_at = clock_timestamp()
  FROM targets WHERE c.id = targets.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION merit_invalidate_assignment_chats() FROM PUBLIC;
CREATE TRIGGER assistant_assignment_revoked
AFTER UPDATE OF status, membership_id, reviewer_user_id, access_revoked_at OR DELETE ON review_assignments
FOR EACH ROW EXECUTE FUNCTION merit_invalidate_assignment_chats();
--> statement-breakpoint
CREATE FUNCTION merit_invalidate_disabled_user_chats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  WITH targets AS MATERIALIZED (
    SELECT id FROM public.assistant_conversations
    WHERE user_id = OLD.id AND status <> 'unavailable'
    ORDER BY id FOR UPDATE
  )
  UPDATE public.assistant_conversations c
  SET status = 'unavailable', revision = c.revision + 1, updated_at = clock_timestamp()
  FROM targets WHERE c.id = targets.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION merit_invalidate_disabled_user_chats() FROM PUBLIC;
CREATE TRIGGER assistant_owner_disabled AFTER UPDATE OF active ON app_users FOR EACH ROW
WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION merit_invalidate_disabled_user_chats();
--> statement-breakpoint
-- Reconciliation discovers committed reviewer messages that still await delivery across
-- workspaces. It returns identifiers only, for the newest message of each kind per assignment and
-- only while delivery could proceed: an active acting user with a membership in a workspace that
-- is still active, and for an invitation, an assignment still invited and unexpired. Reading,
-- sending and recording an outcome always open a new transaction scoped to the returned user.
-- Invitations and manual retries act for the manager who queued the delivery. Initial submission
-- notices act for the submitting reviewer while that reviewer is still active, then for the
-- assignment's requesting manager. The recipient stays the same on every attempt.
CREATE FUNCTION merit_reviewer_message_actor(target_message uuid) RETURNS text
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(
    CASE WHEN m.delivery_manager_user_id IS NULL AND m.kind = 'submission'
               AND a.access_revoked_at IS NULL THEN reviewer.user_id END,
    manager.user_id)
  FROM public.reviewer_messages m
  JOIN public.review_assignments a ON a.id = m.assignment_id
  JOIN public.organizations o ON o.id = a.organization_id
  LEFT JOIN (
    public.memberships reviewer JOIN public.app_users r ON r.id = reviewer.user_id AND r.active
  ) ON reviewer.id = a.membership_id AND reviewer.organization_id = a.organization_id
    AND reviewer.user_id = a.reviewer_user_id AND reviewer.role IN ('reviewer', 'program_manager')
  LEFT JOIN (
    public.memberships manager JOIN public.app_users u ON u.id = manager.user_id AND u.active
  ) ON manager.organization_id = a.organization_id AND manager.role = 'program_manager'
    AND manager.user_id = coalesce(m.delivery_manager_user_id, a.manager_user_id)
  WHERE m.id = target_message AND public.merit_workspace_active(o.kind, o.demo_expires_at)
$$;
REVOKE ALL ON FUNCTION merit_reviewer_message_actor(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION merit_pending_reviewer_messages(batch_size integer, after_id uuid)
RETURNS TABLE ("messageId" uuid, "assignmentId" uuid, kind text, "userId" text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT m.id, m.assignment_id, m.kind, actor.user_id
  FROM public.reviewer_messages m
  JOIN public.review_assignments a ON a.id = m.assignment_id
  CROSS JOIN LATERAL public.merit_reviewer_message_actor(m.id) AS actor(user_id)
  WHERE m.status = 'pending' AND m.id > after_id AND actor.user_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.reviewer_messages newer
      WHERE newer.assignment_id = m.assignment_id AND newer.kind = m.kind
        AND (newer.created_at, newer.id) > (m.created_at, m.id))
    AND (m.kind = 'submission' OR (a.status = 'invited' AND a.expires_at > statement_timestamp()))
  ORDER BY m.id LIMIT greatest(0, least(batch_size, 100))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION merit_pending_reviewer_messages(integer, uuid) FROM PUBLIC;
--> statement-breakpoint
-- A retry puts a failed message back to pending with a fresh delivery token, for a manager's
-- notice retry and for the assistant's retry of its own invitation. The message keeps its ID.
-- A current manager can also reclaim a pending submission that lost its acting member.
-- Only the newest message is revived. An invitation must still be invited and unexpired.
CREATE FUNCTION merit_retry_reviewer_message(message_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH reset AS (
    UPDATE public.reviewer_messages m
      SET status = 'pending', delivery_token = gen_random_uuid(),
          delivery_manager_user_id = public.merit_scope()->>'userId'
      WHERE m.id = message_id
        AND (m.status = 'failed' OR (m.status = 'pending' AND m.kind = 'submission'
          AND public.merit_reviewer_message_actor(m.id) IS NULL))
        AND (public.merit_scope()->>'kind') = 'workspace'
        AND NOT EXISTS (
          SELECT 1 FROM public.reviewer_messages newer
          WHERE newer.assignment_id = m.assignment_id AND newer.kind = m.kind
            AND (newer.created_at, newer.id) > (m.created_at, m.id))
        AND EXISTS (
          SELECT 1 FROM public.review_assignments a
          JOIN public.memberships manager ON manager.organization_id = a.organization_id
            AND manager.user_id = public.merit_scope()->>'userId' AND manager.role = 'program_manager'
          WHERE a.id = m.assignment_id AND a.organization_id IN (SELECT public.merit_workspace_ids())
            AND (m.kind = 'submission' OR (a.status = 'invited' AND a.expires_at > clock_timestamp())))
      RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM reset)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION merit_retry_reviewer_message(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE INDEX "reviewer_messages_pending" ON "reviewer_messages" USING btree ("id") WHERE "reviewer_messages"."status" = 'pending';
--> statement-breakpoint
-- Withdrawing consent stops every member's running chat in the workspace before the consent row
-- is deleted, and returns only those ids so Merit can cancel their work. A member's chat is
-- private; nothing is returned or changed for anyone who is not an administrator of this
-- workspace, or for another workspace. Call it in the administrator's own transaction.
CREATE FUNCTION merit_stop_workspace_assistant_turns() RETURNS SETOF text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  conversation_id text;
BEGIN
  FOR conversation_id IN
    SELECT c.id FROM public.assistant_conversations c
    WHERE c.status = 'running'
      AND (public.merit_scope()->>'kind') = 'workspace'
      AND c.organization_id IN (SELECT public.merit_workspace_ids())
      AND EXISTS (
        SELECT 1 FROM public.memberships m
        WHERE m.organization_id = c.organization_id
          AND m.user_id = public.merit_scope()->>'userId'
          AND (m.administration IN ('administrator', 'owner') OR EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = c.organization_id AND o.kind = 'demo')))
    ORDER BY c.id
    FOR UPDATE OF c
  LOOP
    UPDATE public.assistant_conversations
      SET status = 'stopped',
          revision = revision + 1,
          updated_at = clock_timestamp(),
          stopped_by_consent = true, model_attempt_id = NULL,
          model_attempt_until = NULL, model_attempt_sent = NULL
      WHERE id = conversation_id;
    RETURN NEXT conversation_id;
  END LOOP;
  RETURN;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION merit_stop_workspace_assistant_turns() FROM PUBLIC;
--> statement-breakpoint
-- Terminal transitions, including replacement and loss of issuer access, erase the envelope
-- in the same transaction even when no worker is running.
CREATE FUNCTION merit_discard_invitation_dispatch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  NEW.dispatch_ciphertext := NULL;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER discard_invitation_dispatch BEFORE UPDATE OF revoked_at, accepted_at, delivery
ON organization_invitations FOR EACH ROW
WHEN (NEW.dispatch_ciphertext IS NOT NULL AND
  (NEW.revoked_at IS NOT NULL OR NEW.accepted_at IS NOT NULL OR NEW.delivery <> 'pending'))
EXECUTE FUNCTION merit_discard_invitation_dispatch();
--> statement-breakpoint
-- Reconcile only sealed handoffs. A scan also discards bounded batches of obsolete handoffs,
-- including invitations that expired while all workers were offline.
CREATE FUNCTION merit_pending_invitation_dispatches(batch_size integer, after_id text)
RETURNS TABLE ("invitationId" text, ciphertext text)
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.organization_invitations i SET dispatch_ciphertext = NULL
  WHERE i.id IN (
    SELECT stale.id FROM public.organization_invitations stale
    WHERE stale.dispatch_ciphertext IS NOT NULL AND stale.expires_at <= statement_timestamp()
    ORDER BY stale.id LIMIT greatest(0, least(batch_size, 100)) FOR UPDATE SKIP LOCKED
  );
  RETURN QUERY
    SELECT i.id, i.dispatch_ciphertext FROM public.organization_invitations i
    WHERE i.dispatch_ciphertext IS NOT NULL AND i.id > after_id AND i.delivery = 'pending'
      AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > statement_timestamp()
    ORDER BY i.id LIMIT greatest(0, least(batch_size, 100));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION merit_pending_invitation_dispatches(integer, text) FROM PUBLIC;
--> statement-breakpoint
-- Acknowledging the handoff requires the matching token hash and can only erase the envelope.
CREATE FUNCTION merit_acknowledge_invitation_dispatch(invitation_id text, expected_hash text)
RETURNS void LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.organization_invitations SET dispatch_ciphertext = NULL
  WHERE id IN (
    SELECT pending.id FROM public.organization_invitations pending
    WHERE pending.id = invitation_id AND pending.token_hash = expected_hash
      AND pending.dispatch_ciphertext IS NOT NULL FOR UPDATE SKIP LOCKED
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION merit_acknowledge_invitation_dispatch(text, text) FROM PUBLIC;
--> statement-breakpoint
-- A saved run and everything under it is immutable while its application exists. Children are
-- written with their run and never later; removal happens only with their application (an
-- in-preparation application deleted) or their workspace.
CREATE FUNCTION ai_reviews_preserve() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  owner_exists boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.ai_reviews WHERE id = NEW.ai_review_id AND public.merit_version_is_recording(tableoid, ctid)
    ) THEN
      RAISE EXCEPTION 'Recorded AI reviews cannot be changed while their application exists' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'ai_reviews' THEN
      SELECT EXISTS (SELECT 1 FROM public.application_cases WHERE id = OLD.case_id) INTO owner_exists;
    ELSE
      SELECT EXISTS (SELECT 1 FROM public.ai_reviews WHERE id = OLD.ai_review_id) INTO owner_exists;
    END IF;
    IF NOT owner_exists THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'Recorded AI reviews cannot be changed while their application exists' USING ERRCODE = '23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER ai_reviews_immutable BEFORE UPDATE OR DELETE ON ai_reviews FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_sections_recording AFTER INSERT ON ai_review_sections FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_sections_immutable BEFORE UPDATE OR DELETE ON ai_review_sections FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_items_recording AFTER INSERT ON ai_review_items FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_items_immutable BEFORE UPDATE OR DELETE ON ai_review_items FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_citations_recording AFTER INSERT ON ai_review_citations FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_citations_immutable BEFORE UPDATE OR DELETE ON ai_review_citations FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_questions_recording AFTER INSERT ON ai_review_questions FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
CREATE TRIGGER ai_review_questions_immutable BEFORE UPDATE OR DELETE ON ai_review_questions FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
--> statement-breakpoint
CREATE TABLE "provider_admissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "provider_admissions_kind_check" CHECK ("provider_admissions"."kind" IN ('assistant_step', 'ai_review')),
	CONSTRAINT "provider_admissions_finished_check" CHECK ("provider_admissions"."finished_at" IS NULL OR "provider_admissions"."finished_at" >= "provider_admissions"."started_at"),
	CONSTRAINT "provider_admissions_owner_key" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "provider_admissions" ADD CONSTRAINT "provider_admissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_admissions" ADD CONSTRAINT "provider_admissions_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_admissions_started_idx" ON "provider_admissions" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE INDEX "provider_admissions_user_idx" ON "provider_admissions" USING btree ("user_id");
--> statement-breakpoint
-- Any current member of the workspace can admit a call, including a reviewer using the assistant.
ALTER TABLE provider_admissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_access ON provider_admissions USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership())
);
--> statement-breakpoint
-- Row security hides another workspace's conversations, so one person could otherwise start a
-- running turn in each workspace. The count sees every workspace.
CREATE FUNCTION merit_user_running_assistant_conversations()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*)::integer FROM public.assistant_conversations c
  WHERE public.merit_scope()->>'kind' = 'workspace'
    AND EXISTS (SELECT 1 FROM public.merit_workspace_ids())
    AND c.user_id = public.merit_scope()->>'userId'
    AND c.status = 'running'
$$;
REVOKE ALL ON FUNCTION merit_user_running_assistant_conversations() FROM PUBLIC;
--> statement-breakpoint
-- The runtime role may insert a call and finish it, not delete the log. Pruning a day-old row
-- is the one delete, and it runs as the table owner.
CREATE FUNCTION merit_prune_provider_admissions()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.provider_admissions
  WHERE public.merit_scope()->>'kind' = 'workspace'
    AND organization_id IN (SELECT public.merit_workspace_ids())
    AND started_at < statement_timestamp() - interval '24 hours'
$$;
REVOKE ALL ON FUNCTION merit_prune_provider_admissions() FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "ai_review_run_leases" (
	"organization_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" text NOT NULL,
	"user_id" text NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"admission_id" uuid NOT NULL,
	CONSTRAINT "ai_review_run_leases_organization_id_run_id_pk" PRIMARY KEY("organization_id","run_id"),
	CONSTRAINT "ai_review_run_leases_admission_key" UNIQUE("organization_id","admission_id")
);
--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_organization_id_admission_id_provider_admissions_organization_id_id_fk" FOREIGN KEY ("organization_id","admission_id") REFERENCES "public"."provider_admissions"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_run_fk" FOREIGN KEY ("organization_id","run_id","case_id") REFERENCES "public"."ai_review_runs"("organization_id","run_id","case_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_run_leases" ADD CONSTRAINT "ai_review_run_leases_organization_id_case_id_application_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."application_cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_case_idx" ON "ai_review_run_leases" USING btree ("organization_id","case_id");--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_run_idx" ON "ai_review_run_leases" USING btree ("organization_id","run_id","case_id");--> statement-breakpoint
CREATE INDEX "ai_review_run_leases_user_idx" ON "ai_review_run_leases" USING btree ("user_id");
--> statement-breakpoint
-- AI reviews and a run's lease belong to program-manager work in one workspace (the work_on_grants
-- policy). Neither discovery nor an assignment scope reaches them, and a reviewer member's
-- connection can never read one.

ALTER TABLE ai_review_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY manager_run ON ai_review_runs USING (
  organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = 'program_manager')
);
--> statement-breakpoint
-- Worker discovery carries identifiers only. Reading the pinned material requires a new
-- transaction under the original manager's current workspace access.
CREATE FUNCTION merit_pending_ai_review_runs(after_org text, after_run uuid, batch_size int)
RETURNS TABLE ("organizationId" text, "runId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.organization_id, r.run_id FROM public.ai_review_runs r
  JOIN public.organizations o ON o.id = r.organization_id
  JOIN public.app_users u ON u.id = r.user_id
  WHERE r.state IN ('queued','running') AND (after_org IS NULL OR (r.organization_id,r.run_id) > (after_org,after_run))
    AND u.active AND public.merit_workspace_active(o.kind, o.demo_expires_at)
  ORDER BY r.organization_id,r.run_id LIMIT greatest(0,least(batch_size,100))
$$;
REVOKE ALL ON FUNCTION merit_pending_ai_review_runs(text,uuid,int) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION merit_ai_review_run_address(org text, run uuid)
RETURNS TABLE ("userId" text, "workspaceSlug" text, "publicId" text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.user_id, o.slug, r.case_id FROM public.ai_review_runs r
  JOIN public.organizations o ON o.id=r.organization_id
  WHERE r.organization_id=org AND r.run_id=run AND r.state IN ('queued','running')
$$;
REVOKE ALL ON FUNCTION merit_ai_review_run_address(text,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION merit_workspace_active_ai_review_runs()
RETURNS TABLE ("organizationId" text, "runId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.organization_id, r.run_id FROM public.ai_review_runs r
  WHERE r.state IN ('queued','running') AND public.merit_scope()->>'kind'='workspace'
    AND r.organization_id IN (SELECT public.merit_workspace_ids())
    AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.organization_id=r.organization_id
      AND m.user_id=public.merit_scope()->>'userId' AND (m.administration IN ('administrator','owner') OR EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = r.organization_id AND o.kind = 'demo')))
$$;
REVOKE ALL ON FUNCTION merit_workspace_active_ai_review_runs() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION merit_cancel_unconsented_ai_review_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  WITH targets AS MATERIALIZED (
    SELECT organization_id, run_id FROM public.ai_review_runs
    WHERE organization_id = OLD.organization_id AND state IN ('queued','running')
    ORDER BY organization_id, run_id FOR UPDATE
  )
  UPDATE public.ai_review_runs r SET state = 'cancelled'
  FROM targets WHERE (r.organization_id, r.run_id) = (targets.organization_id, targets.run_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION merit_cancel_unconsented_ai_review_runs() FROM PUBLIC;
CREATE TRIGGER ai_review_consent_revoked AFTER DELETE ON assistant_consents
FOR EACH ROW EXECUTE FUNCTION merit_cancel_unconsented_ai_review_runs();
--> statement-breakpoint
-- Losing authority must settle the run even if the former manager can no longer open it.
CREATE FUNCTION merit_cancel_unauthorized_ai_review_runs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  revoked_user text;
  revoked_workspace text;
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    IF TG_OP <> 'DELETE' AND NEW.role = 'program_manager' AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id THEN
      RETURN NULL;
    END IF;
    revoked_user := OLD.user_id;
    revoked_workspace := OLD.organization_id;
  ELSIF NOT NEW.active THEN
    revoked_user := OLD.id;
  ELSE
    RETURN NULL;
  END IF;
  WITH targets AS MATERIALIZED (
    SELECT organization_id, run_id FROM public.ai_review_runs
    WHERE user_id = revoked_user AND (revoked_workspace IS NULL OR organization_id = revoked_workspace)
      AND state IN ('queued','running')
    ORDER BY organization_id, run_id FOR UPDATE
  )
  UPDATE public.ai_review_runs r SET state = 'cancelled'
  FROM targets WHERE (r.organization_id, r.run_id) = (targets.organization_id, targets.run_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION merit_cancel_unauthorized_ai_review_runs() FROM PUBLIC;
-- PostgreSQL fires triggers of the same kind in name order. Lock chats before
-- runs, as consent withdrawal does.
CREATE TRIGGER cancel_ai_reviews_membership_revoked AFTER UPDATE OF role,user_id OR DELETE ON memberships
FOR EACH ROW EXECUTE FUNCTION merit_cancel_unauthorized_ai_review_runs();
CREATE TRIGGER cancel_ai_reviews_user_disabled AFTER UPDATE OF active ON app_users
FOR EACH ROW EXECUTE FUNCTION merit_cancel_unauthorized_ai_review_runs();
--> statement-breakpoint
-- AI reviews belong to program-manager work in one workspace (the work_on_grants policy). Neither
-- discovery nor an assignment scope reaches them, and a reviewer member's connection can never read one.
DO $policies$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['ai_reviews', 'ai_review_sections', 'ai_review_items',
    'ai_review_citations', 'ai_review_questions', 'ai_review_run_leases']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY manager_access ON %I USING (
      organization_id IN (SELECT organization_id FROM merit_workspace_membership() WHERE role = ''program_manager'')
    )', relation);
  END LOOP;
END $policies$;
--> statement-breakpoint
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
	CONSTRAINT "ai_provider_attempts_provider_check" CHECK ("ai_provider_attempts"."provider" IN ('openai', 'anthropic')),
	CONSTRAINT "ai_provider_attempts_outcome_check" CHECK ("ai_provider_attempts"."outcome" IN ('succeeded', 'http_error', 'network_error', 'timeout', 'cancelled', 'invalid_response', 'invalid_output', 'criteria_mismatch', 'unverifiable_citation', 'amount_exceeds_request', 'not_sent')),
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
	CONSTRAINT "ai_provider_attempts_cached_input_check" CHECK ("ai_provider_attempts"."cached_input_tokens" IS NULL OR ("ai_provider_attempts"."input_tokens" IS NOT NULL AND "ai_provider_attempts"."cached_input_tokens" <= "ai_provider_attempts"."input_tokens")),
	CONSTRAINT "ai_provider_attempts_completion_check" CHECK ("ai_provider_attempts"."completed_at" IS NULL OR "ai_provider_attempts"."completed_at" >= "ai_provider_attempts"."started_at")
);
--> statement-breakpoint
ALTER TABLE "ai_provider_attempts" ADD CONSTRAINT "ai_provider_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_provider_attempts_workspace_time_idx" ON "ai_provider_attempts" USING btree ("organization_id","started_at");
--> statement-breakpoint
CREATE TABLE "ai_provider_spend" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"demo_organization_id" text,
	"reserved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"amount_micros" bigint NOT NULL,
	CONSTRAINT "ai_provider_spend_amount_check" CHECK ("ai_provider_spend"."amount_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_provider_spend" ADD CONSTRAINT "ai_provider_spend_demo_organization_id_organizations_id_fk" FOREIGN KEY ("demo_organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_provider_spend_time_idx" ON "ai_provider_spend" USING btree ("reserved_at");--> statement-breakpoint
CREATE INDEX "ai_provider_spend_demo_organization_idx" ON "ai_provider_spend" USING btree ("demo_organization_id");--> statement-breakpoint
ALTER TABLE ai_provider_spend ENABLE ROW LEVEL SECURITY;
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
-- Only a worker holding the private id of a live attempt may reserve a request.
-- All workspaces and both AI features serialize this short check-and-insert.
CREATE FUNCTION public.merit_reserve_ai_spend(org text, receipt uuid, requested_micros bigint)
RETURNS TABLE(allowed boolean, retry_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  now_at timestamptz;
  month_start timestamptz;
  demo boolean;
  next_time timestamptz;
BEGIN
  IF requested_micros IS NULL OR requested_micros <= 0 THEN
    RAISE EXCEPTION 'Invalid AI spending reservation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('merit:ai-provider-spend', 0));
  SELECT o.kind = 'demo' INTO demo FROM public.ai_provider_attempts a
    JOIN public.organizations o ON o.id = a.organization_id
    WHERE a.organization_id = org AND a.attempt_id = receipt AND a.outcome IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF requested_micros > 6000000 OR (demo AND requested_micros > 2000000) THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;

  now_at := clock_timestamp();
  month_start := date_trunc('month', now_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  DELETE FROM public.ai_provider_spend
    WHERE reserved_at < least(month_start, now_at - interval '24 hours');

  -- Reading newest-first identifies the newest reservation that has to expire for the
  -- requested amount to fit. A month boundary never shortens a rolling 24-hour window.
  WITH spending AS (
    SELECT reserved_at,
      sum(amount_micros) FILTER (WHERE reserved_at >= month_start) OVER () AS monthly,
      sum(amount_micros) OVER recent AS daily,
      sum(amount_micros) FILTER (WHERE demo_organization_id = org) OVER recent AS demo_daily
    FROM public.ai_provider_spend
    WINDOW recent AS (ORDER BY reserved_at DESC RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
  )
  SELECT greatest(
    CASE WHEN max(monthly) + requested_micros > 90000000 THEN
      ((month_start AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' END,
    max(reserved_at) FILTER (WHERE reserved_at > now_at - interval '24 hours'
      AND (daily + requested_micros > 6000000 OR (demo AND demo_daily + requested_micros > 2000000)))
      + interval '24 hours'
  ) INTO next_time FROM spending;
  IF next_time IS NOT NULL THEN
    RETURN QUERY SELECT false, next_time;
    RETURN;
  END IF;
  INSERT INTO public.ai_provider_spend(attempt_id, demo_organization_id, reserved_at, amount_micros)
    VALUES (receipt, CASE WHEN demo THEN org END, now_at, requested_micros);
  RETURN QUERY SELECT true, NULL::timestamptz;
END;
$$;
REVOKE ALL ON FUNCTION public.merit_reserve_ai_spend(text,uuid,bigint) FROM PUBLIC;
--> statement-breakpoint
-- A worker holds a fresh attempt UUID from the authorized claim. Its receipt remains valid
-- after access changes. Repeated settlement and late settlement after workspace deletion are no-ops.
CREATE FUNCTION public.merit_settle_ai_provider_attempt(
  org text, receipt uuid, result text, duration_ms integer, response_status integer,
  provider_request_id text, backoff_ms integer, inputs integer, outputs integer,
  cached_inputs integer, response_model text, settled_micros bigint
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH settled AS (UPDATE public.ai_provider_attempts
  SET outcome = result, completed_at = clock_timestamp(), elapsed_ms = duration_ms,
    http_status = response_status, request_id = provider_request_id, retry_after_ms = backoff_ms,
    input_tokens = inputs, output_tokens = outputs, cached_input_tokens = cached_inputs,
    returned_model = response_model
  WHERE organization_id = org AND attempt_id = receipt AND outcome IS NULL
  RETURNING attempt_id)
  UPDATE public.ai_provider_spend s SET amount_micros = settled_micros
  FROM settled WHERE s.attempt_id = settled.attempt_id AND settled_micros IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.merit_settle_ai_provider_attempt(text,uuid,text,integer,integer,text,integer,integer,integer,integer,text,bigint) FROM PUBLIC;

--> statement-breakpoint
-- The submission holds the case lock. Read the next case-wide position and previous
-- judgment for this request's contact without exposing the content of other reviews.
CREATE FUNCTION merit_reviewer_assessment_placement(target_assignment uuid)
RETURNS TABLE(previous_id uuid, next_position integer)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT (SELECT p.id FROM public.assessments p
          WHERE p.case_id = a.case_id AND p.contact_id = r.contact_id
          ORDER BY p.position DESC LIMIT 1),
         (SELECT coalesce(max(p.position) + 1, 0) FROM public.assessments p WHERE p.case_id = a.case_id)
  FROM public.review_assignments a
  JOIN public.review_requests r ON r.case_id = a.case_id AND r.id = a.request_id
  WHERE a.id = target_assignment AND a.status = 'accepted'
    AND a.id IN (SELECT public.merit_reviewer_assignment_ids())
$$;
REVOKE ALL ON FUNCTION merit_reviewer_assessment_placement(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Under the organization-wide advisory lock, the caller needs only whether
-- a submission may queue one email. Other reviewers' messages stay private.
CREATE FUNCTION merit_reviewer_submission_limited(target_assignment uuid)
RETURNS boolean
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((
    SELECT (
      SELECT count(*) FILTER (WHERE m.assignment_id = a.id AND m.created_at > statement_timestamp() - interval '1 minute') > 0
          OR count(*) FILTER (WHERE m.created_at > statement_timestamp() - interval '1 hour') >= 100
          OR count(*) >= 500
      FROM public.reviewer_messages m
      JOIN public.review_assignments other ON other.id = m.assignment_id
      WHERE other.organization_id = a.organization_id AND m.kind = 'submission'
        AND m.created_at > statement_timestamp() - interval '24 hours'
    ) FROM public.review_assignments a
    WHERE a.id = target_assignment AND a.id IN (SELECT public.merit_reviewer_assignment_ids())
  ), true)
$$;
REVOKE ALL ON FUNCTION merit_reviewer_submission_limited(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Cascade and explicit discards both record the object key before the row is gone.
CREATE FUNCTION public.merit_enqueue_file_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.object_key IS NOT NULL THEN
    INSERT INTO public.pending_file_deletions (object_key)
    VALUES (OLD.object_key)
    ON CONFLICT (object_key) DO NOTHING;
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION public.merit_enqueue_file_deletion() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER application_pdfs_enqueue_deletion
BEFORE DELETE ON application_pdfs
FOR EACH ROW EXECUTE FUNCTION public.merit_enqueue_file_deletion();
--> statement-breakpoint
-- The runtime role cannot delete attachment rows directly. This removes one unattached
-- file staged by the current workspace actor; the trigger records any object key.
CREATE FUNCTION public.merit_discard_staged_pdf(pdf_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.application_pdfs
  WHERE id = pdf_id
    AND attached_at IS NULL
    AND (public.merit_scope()->>'kind') = 'workspace'
    AND uploader_id = public.merit_scope()->>'userId'
    AND organization_id IN (SELECT public.merit_workspace_ids());
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count > 0;
END
$$;
REVOKE ALL ON FUNCTION public.merit_discard_staged_pdf(uuid) FROM PUBLIC;
