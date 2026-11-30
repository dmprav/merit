-- Stop one running turn the way a person's Stop does. Pending and approved actions end, a
-- committed delivery keeps its ticket, and a slow-tool claim stays so settlement can record an
-- outcome already saved. The conversation state is otherwise opaque; missing groups are left
-- alone. Only the consent function below calls this.
CREATE FUNCTION public.merit_stop_assistant_turn(state jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  result jsonb := state - 'modelAttempt';
  groups jsonb := result -> 'groups';
  rebuilt_groups jsonb := '[]'::jsonb;
  group_item jsonb;
  actions jsonb;
  rebuilt_actions jsonb;
  action jsonb;
  group_index integer;
  action_index integer;
BEGIN
  result := jsonb_set(result, '{deferred}', '[]'::jsonb, true);
  IF jsonb_typeof(groups) IS DISTINCT FROM 'array' THEN
    RETURN result;
  END IF;
  FOR group_index IN 0 .. jsonb_array_length(groups) - 1 LOOP
    group_item := groups -> group_index;
    actions := group_item -> 'actions';
    IF jsonb_typeof(group_item) IS DISTINCT FROM 'object'
       OR jsonb_typeof(actions) IS DISTINCT FROM 'array' THEN
      rebuilt_groups := rebuilt_groups || jsonb_build_array(group_item);
      CONTINUE;
    END IF;
    rebuilt_actions := '[]'::jsonb;
    FOR action_index IN 0 .. jsonb_array_length(actions) - 1 LOOP
      action := actions -> action_index;
      IF jsonb_typeof(action) = 'object'
         AND action ->> 'status' = 'delivering'
         AND jsonb_typeof(action -> 'delivery') = 'object' THEN
        IF jsonb_typeof(action -> 'deliveryAttempt') IS DISTINCT FROM 'object' THEN
          action := jsonb_set(
            action,
            '{deliveryAttempt}',
            jsonb_build_object('id', gen_random_uuid()::text),
            true);
        END IF;
        action := jsonb_set(
          action,
          '{result}',
          CASE
            WHEN jsonb_typeof(action -> 'result') = 'object' THEN action -> 'result'
            ELSE '{}'::jsonb
          END || jsonb_build_object('delivery', 'unconfirmed'),
          true);
      END IF;
      IF jsonb_typeof(action) = 'object'
         AND action ->> 'status' IN ('approved', 'waiting', 'delivering') THEN
        action := jsonb_set(action, '{status}', '"stopped"'::jsonb);
      END IF;
      rebuilt_actions := rebuilt_actions || jsonb_build_array(action);
    END LOOP;
    group_item := jsonb_set(group_item, '{actions}', rebuilt_actions);
    rebuilt_groups := rebuilt_groups || jsonb_build_array(group_item);
  END LOOP;
  RETURN jsonb_set(result, '{groups}', rebuilt_groups);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.merit_stop_assistant_turn(jsonb) FROM PUBLIC;
--> statement-breakpoint
-- The consent function runs as its owner and is the only caller. The runtime role never is.
GRANT EXECUTE ON FUNCTION public.merit_stop_assistant_turn(jsonb) TO CURRENT_USER;
--> statement-breakpoint
-- Withdrawing consent stops every member's running chat in the workspace before the consent row
-- is deleted, and returns only those ids so Merit can cancel their work. A member's chat is
-- private; nothing is returned or changed for anyone who is not an administrator of this
-- workspace, or for another workspace. Call it in the administrator's own transaction.
CREATE OR REPLACE FUNCTION merit_workspace_running_assistant_conversations() RETURNS SETOF text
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
          AND m.administration IN ('administrator', 'owner'))
    ORDER BY c.id
    FOR UPDATE OF c
  LOOP
    UPDATE public.assistant_conversations
      SET status = 'stopped',
          revision = revision + 1,
          updated_at = clock_timestamp(),
          state = public.merit_stop_assistant_turn(state)
      WHERE id = conversation_id;
    RETURN NEXT conversation_id;
  END LOOP;
  RETURN;
END
$$;
--> statement-breakpoint
-- A stopped chat is discovered only to settle work that already started: a slow-tool claim, or a
-- delivery Stop left unconfirmed. Neither path calls the provider again.
CREATE OR REPLACE FUNCTION merit_running_assistant_conversations(batch_size integer, after_id text)
RETURNS TABLE ("userId" text, "workspaceSlug" text, id text, revision integer)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.user_id, o.slug, c.id, c.revision FROM public.assistant_conversations c
  JOIN public.assistant_consents consent ON consent.organization_id = c.organization_id
  JOIN public.organizations o ON o.id = c.organization_id
  JOIN public.memberships m ON m.id = c.membership_id AND m.user_id = c.user_id AND m.organization_id = c.organization_id
  JOIN public.app_users u ON u.id = c.user_id
  WHERE (c.status = 'running' OR (c.status = 'stopped' AND jsonb_path_exists(c.state,
      '$.groups[*].actions[*] ? (@.status == "stopped" && (exists(@.executing) || (exists(@.delivery) && exists(@.deliveryAttempt))))')))
    AND c.id > after_id AND u.active AND public.merit_workspace_active(o.kind, o.demo_expires_at)
  ORDER BY c.id LIMIT greatest(0, least(batch_size, 100))
$$;
