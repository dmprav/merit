-- Run with psql -v web_role=... after runtime-grants.sql.
-- The worker's workspace tools do not handle sessions, onboarding, or navigation.
GRANT SELECT, INSERT ON guest_sessions, access_requests, access_request_limits,
  demo_entry_limits, grant_navigation_pins TO :"web_role";
GRANT INSERT ON app_users, organizations, memberships, organization_invitations TO :"web_role";
GRANT DELETE ON memberships TO :"web_role";
GRANT UPDATE (demo_expires_at) ON organizations TO :"web_role";
GRANT UPDATE (role, administration) ON memberships TO :"web_role";
GRANT UPDATE (revoked_at, accepted_at, accepted_by) ON organization_invitations TO :"web_role";
GRANT UPDATE (expires_at) ON guest_sessions TO :"web_role";
GRANT UPDATE (reviewed_at, reviewed_by) ON access_requests TO :"web_role";
GRANT UPDATE (attempts) ON access_request_limits, demo_entry_limits TO :"web_role";
GRANT UPDATE (position) ON grant_navigation_pins TO :"web_role";
GRANT DELETE ON access_request_limits, grant_navigation_pins TO :"web_role";
GRANT INSERT, DELETE ON assistant_consents TO :"web_role";
GRANT EXECUTE ON FUNCTION public.merit_stop_workspace_assistant_turns() TO :"web_role";
GRANT EXECUTE ON FUNCTION public.merit_workspace_active_ai_review_runs() TO :"web_role";
GRANT EXECUTE ON FUNCTION public.merit_discard_staged_pdf(uuid) TO :"web_role";
