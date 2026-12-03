-- Run with psql -v runtime_role=... against the migrated database.
-- Re-applying the file removes privileges an earlier revision granted this role.
REVOKE UPDATE (id) ON app_users FROM :"runtime_role";
REVOKE UPDATE (user_id) ON memberships FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_finish_reviewer_message(uuid, uuid, text) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_assistant_conversations_needing_work(integer, text) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_pending_reviewer_messages(integer, uuid) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_pending_invitation_dispatches(integer, text) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_acknowledge_invitation_dispatch(text, text) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_pending_ai_review_runs(text, uuid, int) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_ai_review_run_address(text, uuid) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_settle_ai_provider_attempt(text, uuid, text, integer, integer, text, integer, integer, integer, integer, text, bigint) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_reviewer_message_actor(uuid) FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_reserve_ai_spend(text, uuid, bigint) FROM :"runtime_role";
GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_version_is_recording(oid, tid) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_assignment_summary() TO :"runtime_role";
GRANT SELECT, INSERT ON app_users, guest_sessions, organizations, memberships, organization_invitations,
  access_requests, access_request_limits, demo_entry_limits, grant_navigation_pins, contacts,
  funding_rounds, round_creation_receipts, criteria_versions, criteria_version_items,
  application_pdfs, application_cases, application_creation_receipts, material_versions, material_version_answers,
  material_version_evidence, material_drafts, material_draft_answers, review_assignments,
  review_requests, review_states, reviewer_command_receipts, reviewer_drafts, reviewer_draft_observations,
  reviewer_messages, assessments, assessment_versions, assessment_version_observations,
  recommendation_versions, committee_decision_versions, decision_condition_confirmations, audit_events, ai_reviews, ai_review_sections,
  ai_review_items, ai_review_citations, ai_review_questions TO :"runtime_role";
GRANT UPDATE ON guest_sessions, access_request_limits, demo_entry_limits, grant_navigation_pins,
  contacts, funding_rounds, application_cases, material_drafts, review_assignments,
  review_requests, review_states, reviewer_drafts TO :"runtime_role";
GRANT UPDATE (case_id, attached_at) ON application_pdfs TO :"runtime_role";
GRANT UPDATE (name) ON app_users TO :"runtime_role";
GRANT UPDATE (name, demo_expires_at) ON organizations TO :"runtime_role";
GRANT UPDATE (role, administration, version) ON memberships TO :"runtime_role";
GRANT UPDATE (revoked_at, accepted_at, accepted_by, delivery) ON organization_invitations TO :"runtime_role";
GRANT UPDATE (reviewed_at, reviewed_by) ON access_requests TO :"runtime_role";
GRANT DELETE ON memberships, access_request_limits, grant_navigation_pins, funding_rounds,
  application_cases, material_drafts, material_draft_answers, reviewer_draft_observations TO :"runtime_role";
GRANT SELECT, INSERT ON assistant_messages, assistant_sources, assistant_message_citations TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON assistant_consents, assistant_conversations, assistant_dependencies, assistant_actions TO :"runtime_role";
GRANT UPDATE (status, state, revision, updated_at, stopped_by_consent, model_attempt_id, model_attempt_until, model_attempt_sent) ON assistant_conversations TO :"runtime_role";
GRANT SELECT, INSERT ON provider_admissions TO :"runtime_role";
GRANT UPDATE (finished_at) ON provider_admissions TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_prune_provider_admissions() TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_review_run_leases TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_user_running_assistant_conversations() TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_retry_reviewer_message(uuid) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_stop_workspace_assistant_turns() TO :"runtime_role";
GRANT SELECT, INSERT ON ai_review_runs TO :"runtime_role";
GRANT UPDATE (state, retry_at) ON ai_review_runs TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_workspace_active_ai_review_runs() TO :"runtime_role";
GRANT INSERT (organization_id, attempt_id, feature, conversation_id, turn_number, run_id, requested_model, provider)
  ON ai_provider_attempts TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_enqueue_file_deletion() TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_discard_staged_pdf(uuid) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_reviewer_assessment_placement(uuid) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_reviewer_submission_limited(uuid) TO :"runtime_role";
