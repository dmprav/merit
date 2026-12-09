-- Run with psql -v runtime_role=... against the migrated database.
-- Re-applying the file removes privileges an earlier revision granted this role.
REVOKE UPDATE (id) ON app_users FROM :"runtime_role";
REVOKE UPDATE (user_id) ON memberships FROM :"runtime_role";
REVOKE ALL ON guest_sessions, access_requests, access_request_limits, demo_entry_limits,
  grant_navigation_pins FROM :"runtime_role";
REVOKE INSERT ON app_users, organizations, memberships, organization_invitations FROM :"runtime_role";
REVOKE DELETE ON memberships FROM :"runtime_role";
REVOKE UPDATE (demo_expires_at) ON organizations FROM :"runtime_role";
REVOKE UPDATE (role, administration) ON memberships FROM :"runtime_role";
REVOKE UPDATE (revoked_at, accepted_at, accepted_by) ON organization_invitations FROM :"runtime_role";
REVOKE INSERT, DELETE ON assistant_consents FROM :"runtime_role";
REVOKE UPDATE ON contacts, funding_rounds, application_cases, material_drafts,
  review_assignments, review_requests, review_states, reviewer_drafts, ai_review_run_leases FROM :"runtime_role";
REVOKE SELECT ON organization_invitations FROM :"runtime_role";
REVOKE SELECT (dispatch_ciphertext) ON organization_invitations FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_enqueue_file_deletion() FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_stop_workspace_assistant_turns() FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_workspace_active_ai_review_runs() FROM :"runtime_role";
REVOKE EXECUTE ON FUNCTION public.merit_discard_staged_pdf(uuid) FROM :"runtime_role";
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
GRANT SELECT ON app_users, organizations, memberships TO :"runtime_role";
GRANT SELECT, INSERT ON contacts,
  funding_rounds, round_creation_receipts, criteria_versions, criteria_version_items,
  application_pdfs, application_cases, application_creation_receipts, material_versions, material_version_answers,
  material_version_evidence, material_drafts, material_draft_answers, review_assignments,
  review_requests, review_states, reviewer_command_receipts, reviewer_drafts, reviewer_draft_observations,
  reviewer_messages, assessments, assessment_versions, assessment_version_observations,
  recommendation_versions, committee_decision_versions, decision_condition_confirmations, audit_events, ai_reviews, ai_review_sections,
  ai_review_items, ai_review_citations, ai_review_questions TO :"runtime_role";
GRANT UPDATE (name, email, affiliation, archived, revision) ON contacts TO :"runtime_role";
GRANT UPDATE (title, purpose, manager_name, manager_user_id, currency, budget_minor_units,
  budget_established, budget_previously_established, meeting_date, snapshot_date,
  decision_status, criteria_version, revision, ended_at)
  ON funding_rounds TO :"runtime_role";
GRANT UPDATE (material_version, search_title, search_applicant, intake_status, withdrawn_on,
  withdrawal_reason, withdrawal_recorder_user_id, withdrawal_recorder_name, withdrawal_recorded_at,
  summary, summary_author_user_id, summary_author_name, summary_recorded_at, attention, contact_id, revision)
  ON application_cases TO :"runtime_role";
GRANT UPDATE (base_material_version, kind, title, applicant, project_period, pdfs, requested, reason, revision, updated_at)
  ON material_drafts TO :"runtime_role";
GRANT UPDATE (status, revision, reviewer_user_id, membership_id, assessment_id, conflict,
  accepted_at, expires_at, access_revoked_at) ON review_assignments TO :"runtime_role";
GRANT UPDATE (status, closed_by_user_id, closed_by_name, closed_by_recorded_at,
  closed_by_provenance_interface, closed_by_provenance_client_id, closed_cause) ON review_requests TO :"runtime_role";
GRANT UPDATE (revision) ON review_states TO :"runtime_role";
GRANT UPDATE (position, amount, reasoning, note, revision, last_command_id, updated_at) ON reviewer_drafts TO :"runtime_role";
GRANT UPDATE (case_id, attached_at) ON application_pdfs TO :"runtime_role";
GRANT UPDATE (name) ON app_users TO :"runtime_role";
GRANT UPDATE (name) ON organizations TO :"runtime_role";
GRANT UPDATE (version) ON memberships TO :"runtime_role";
GRANT SELECT (id, organization_id, email, purpose, administration, role, token_hash, invited_by,
  created_at, expires_at, revoked_at, accepted_at, accepted_by, delivery) ON organization_invitations TO :"runtime_role";
GRANT UPDATE (delivery) ON organization_invitations TO :"runtime_role";
GRANT DELETE ON funding_rounds,
  application_cases, material_drafts, material_draft_answers, reviewer_draft_observations TO :"runtime_role";
GRANT SELECT, INSERT ON assistant_messages, assistant_sources, assistant_message_citations TO :"runtime_role";
GRANT SELECT ON assistant_consents TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON assistant_conversations, assistant_dependencies, assistant_actions TO :"runtime_role";
GRANT UPDATE (status, state, revision, updated_at, stopped_by_consent, model_attempt_id, model_attempt_until, model_attempt_sent) ON assistant_conversations TO :"runtime_role";
GRANT SELECT, INSERT ON provider_admissions TO :"runtime_role";
GRANT UPDATE (finished_at) ON provider_admissions TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_prune_provider_admissions() TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON ai_review_run_leases TO :"runtime_role";
GRANT UPDATE (case_id, user_id, claimed_at, admission_id) ON ai_review_run_leases TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_user_running_assistant_conversations() TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_retry_reviewer_message(uuid) TO :"runtime_role";
GRANT SELECT, INSERT ON ai_review_runs TO :"runtime_role";
GRANT UPDATE (state, retry_at) ON ai_review_runs TO :"runtime_role";
GRANT INSERT (organization_id, attempt_id, feature, conversation_id, turn_number, run_id, requested_model, provider)
  ON ai_provider_attempts TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_reviewer_assessment_placement(uuid) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.merit_reviewer_submission_limited(uuid) TO :"runtime_role";
