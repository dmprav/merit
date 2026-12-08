-- Run with psql -v worker_role=... after runtime-grants.sql.
-- These functions reconcile work across tenants or act as a worker-specific authority.
-- Grant them only to the worker login, never to the web login.
GRANT EXECUTE ON FUNCTION public.merit_finish_reviewer_message(uuid, uuid, text) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_assistant_conversations_needing_work(integer, text) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_pending_reviewer_messages(integer, uuid) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_pending_invitation_dispatches(integer, text) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_acknowledge_invitation_dispatch(text, text) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_pending_ai_review_runs(text, uuid, int) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_ai_review_run_address(text, uuid) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_settle_ai_provider_attempt(text, uuid, text, integer, integer, text, integer, integer, integer, integer, text, bigint) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_reviewer_message_actor(uuid) TO :"worker_role";
GRANT EXECUTE ON FUNCTION public.merit_reserve_ai_spend(text, uuid, bigint) TO :"worker_role";
