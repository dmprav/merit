-- An assignment scope is the reviewer who holds that assignment, or its manager
-- reading it to deliver a message. It is not every member of the organization.
CREATE OR REPLACE FUNCTION merit_workspace_ids() RETURNS SETOF text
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
            a.manager_user_id = scope->>'userId'
            OR EXISTS (
              SELECT 1 FROM public.memberships am
              WHERE am.id = a.membership_id
                AND am.organization_id = a.organization_id
                AND am.user_id = scope->>'userId'
                AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = scope->>'userId')
            )
          )
      )
      ELSE false END
$$;
--> statement-breakpoint
-- Demo bootstrap requires an active account. Invitation rows stay visible after
-- expiry or revocation so the bearer can be told why the token cannot be used.
CREATE OR REPLACE FUNCTION merit_onboarding_ids() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH ctx AS (SELECT public.merit_scope() AS scope)
  SELECT scope->>'organizationId' FROM ctx WHERE scope->>'kind' = 'provision'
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
-- One assignment's case, round, and request, and whether the scoped user is its reviewer.
-- SECURITY DEFINER so policies can read those rows without re-entering row security.
CREATE FUNCTION merit_assignment_context()
RETURNS TABLE (assignment_id uuid, case_id text, round_id text, request_id uuid, assignee boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id, a.case_id, c.round_id, a.request_id,
    EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.id = a.membership_id
        AND m.organization_id = a.organization_id
        AND m.user_id = public.merit_scope()->>'userId'
        AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = public.merit_scope()->>'userId')
    )
  FROM public.review_assignments a
  JOIN public.application_cases c ON c.id = a.case_id AND c.organization_id = a.organization_id
  WHERE (public.merit_scope()->>'kind') = 'assignment'
    AND a.id = (public.merit_scope()->>'assignmentId')::uuid
    AND a.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
-- Assignments whose membership the scoped user holds. Managers are not included:
-- they create the empty draft, and they cannot read its content afterwards.
CREATE FUNCTION merit_reviewer_assignment_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id FROM public.review_assignments a
  JOIN public.memberships m ON m.id = a.membership_id AND m.organization_id = a.organization_id
  WHERE (public.merit_scope()->>'kind') IN ('workspace', 'assignment')
    AND m.user_id = public.merit_scope()->>'userId'
    AND (a.reviewer_user_id IS NULL OR a.reviewer_user_id = public.merit_scope()->>'userId')
    AND a.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
CREATE FUNCTION merit_managed_assignment_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.id FROM public.review_assignments a
  WHERE (public.merit_scope()->>'kind') = 'workspace'
    AND a.manager_user_id = public.merit_scope()->>'userId'
    AND a.organization_id IN (SELECT public.merit_workspace_ids())
$$;
--> statement-breakpoint
-- Policy expressions are permission-checked on every branch. A role that only
-- locks a membership must not need SELECT on organization_invitations.
CREATE FUNCTION merit_live_invitation(target_organization_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_invitations i
    WHERE i.token_hash = public.merit_scope()->>'tokenHash'
      AND i.organization_id = target_organization_id
      AND i.revoked_at IS NULL
      AND i.accepted_at IS NULL
      AND i.expires_at > statement_timestamp()
  )
$$;
--> statement-breakpoint
-- Workspace writes stay workspace-only. Assignment reads are added below for the
-- one assignment, so an assignment transaction cannot see the rest of the organization.
DO $policies$
DECLARE
  entry record;
BEGIN
  FOR entry IN SELECT * FROM (VALUES
    ('organization_id IN (SELECT merit_workspace_ids())', ARRAY[
      'application_cases', 'application_creation_receipts', 'audit_events', 'contacts',
      'funding_rounds', 'round_creation_receipts', 'review_assignments',
      'assessment_versions', 'assessments', 'review_requests']),
    ('EXISTS (SELECT 1 FROM application_cases parent WHERE parent.id = case_id)', ARRAY[
      'material_draft_answers', 'material_drafts', 'material_version_answers',
      'material_version_evidence', 'material_versions', 'recommendation_versions',
      'committee_decision_versions', 'assessment_version_observations', 'review_states']),
    ('EXISTS (SELECT 1 FROM funding_rounds parent WHERE parent.id = round_id)', ARRAY[
      'criteria_version_items', 'criteria_versions']),
    ('EXISTS (SELECT 1 FROM review_assignments parent WHERE parent.id = assignment_id)', ARRAY[
      'reviewer_command_receipts', 'reviewer_messages'])
  ) AS groups(predicate, tables) CROSS JOIN LATERAL unnest(tables) AS relation(name)
  LOOP
    EXECUTE format('DROP POLICY workspace_read ON %I', entry.name);
    EXECUTE format('DROP POLICY workspace_write ON %I', entry.name);
    EXECUTE format(
      'CREATE POLICY workspace_read ON %I FOR SELECT USING ((SELECT merit_scope()->>''kind'') IS DISTINCT FROM ''assignment'' AND %s)',
      entry.name, entry.predicate);
    EXECUTE format(
      'CREATE POLICY workspace_write ON %I FOR ALL USING ((SELECT merit_scope()->>''kind'') = ''workspace'' AND %s)',
      entry.name, entry.predicate);
  END LOOP;
END $policies$;
--> statement-breakpoint
DROP POLICY workspace_read ON application_pdfs;
--> statement-breakpoint
CREATE POLICY workspace_read ON application_pdfs FOR SELECT USING (
  (SELECT merit_scope()->>'kind') IS DISTINCT FROM 'assignment'
  AND organization_id IN (SELECT merit_workspace_ids())
);
--> statement-breakpoint
DROP POLICY workspace_read ON reviewer_drafts;
--> statement-breakpoint
DROP POLICY workspace_write ON reviewer_drafts;
--> statement-breakpoint
DROP POLICY workspace_read ON reviewer_draft_observations;
--> statement-breakpoint
DROP POLICY workspace_write ON reviewer_draft_observations;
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
-- SELECT FOR SHARE/UPDATE also has to satisfy an UPDATE policy. The reviewer locks the
-- organization, round, and case, so those rows allow UPDATE for the assignee even though
-- the command does not change them. Column grants still limit which fields can change.
CREATE POLICY assignment_read ON application_cases FOR SELECT USING (
  id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_lock ON application_cases FOR UPDATE USING (
  id IN (SELECT case_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON funding_rounds FOR SELECT USING (
  id IN (SELECT round_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_lock ON funding_rounds FOR UPDATE USING (
  id IN (SELECT round_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_assignments FOR SELECT USING (
  id IN (SELECT assignment_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_assignments FOR UPDATE USING (
  id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_requests FOR SELECT USING (
  id IN (SELECT request_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_requests FOR UPDATE USING (
  id IN (SELECT request_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON review_states FOR SELECT USING (
  case_id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON review_states FOR INSERT WITH CHECK (
  case_id IN (SELECT case_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_update ON review_states FOR UPDATE USING (
  case_id IN (SELECT case_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessments FOR SELECT USING (
  id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessments FOR INSERT WITH CHECK (
  id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
  AND request_id IN (SELECT request_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessment_versions FOR SELECT USING (
  assessment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessment_versions FOR INSERT WITH CHECK (
  assessment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON assessment_version_observations FOR SELECT USING (
  assessment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON assessment_version_observations FOR INSERT WITH CHECK (
  assessment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_versions FOR SELECT USING (
  case_id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_version_answers FOR SELECT USING (
  case_id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_read ON material_version_evidence FOR SELECT USING (
  case_id IN (SELECT case_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_read ON criteria_versions FOR SELECT USING (
  round_id IN (SELECT round_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_read ON criteria_version_items FOR SELECT USING (
  round_id IN (SELECT round_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_read ON reviewer_messages FOR SELECT USING (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context())
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON reviewer_messages FOR INSERT WITH CHECK (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_read ON reviewer_command_receipts FOR SELECT USING (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON reviewer_command_receipts FOR INSERT WITH CHECK (
  assignment_id IN (SELECT assignment_id FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
CREATE POLICY assignment_insert ON audit_events FOR INSERT WITH CHECK (
  (SELECT merit_scope()->>'kind') = 'assignment'
  AND organization_id IN (SELECT merit_workspace_ids())
  AND EXISTS (SELECT 1 FROM merit_assignment_context() WHERE assignee)
);
--> statement-breakpoint
-- Onboarding no longer shares one FOR ALL policy. Invitation acceptance still locks
-- the organization (and an existing membership) before it can explain an expired token,
-- so those UPDATE policies stay; DELETE does not.
DROP POLICY organization_access ON organizations;
--> statement-breakpoint
CREATE POLICY organization_read ON organizations FOR SELECT USING (
  (
    id IN (SELECT merit_workspace_ids())
    AND (SELECT merit_scope()->>'kind') <> 'discovery'
  )
  OR id IN (SELECT merit_onboarding_ids())
);
--> statement-breakpoint
CREATE POLICY organization_update ON organizations FOR UPDATE USING (
  (
    (SELECT merit_scope()->>'kind') = 'workspace'
    AND id IN (SELECT merit_workspace_ids())
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'assignment'
    AND id IN (SELECT merit_workspace_ids())
    AND EXISTS (SELECT 1 FROM merit_assignment_context() WHERE assignee)
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'provision'
    AND id = (SELECT merit_scope()->>'organizationId')
  )
  OR (
    (SELECT merit_scope()->>'kind') IN ('demo', 'invitation')
    AND id IN (SELECT merit_onboarding_ids())
  )
);
--> statement-breakpoint
CREATE POLICY organization_insert ON organizations FOR INSERT WITH CHECK (
  (
    (SELECT merit_scope()->>'kind') = 'provision'
    AND id = (SELECT merit_scope()->>'organizationId')
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'demo'
    AND id = (SELECT merit_scope()->>'newId')
    AND EXISTS (
      SELECT 1 FROM app_users u
      WHERE u.id = (SELECT merit_scope()->>'userId') AND u.active
    )
  )
);
--> statement-breakpoint
DROP POLICY membership_access ON memberships;
--> statement-breakpoint
CREATE POLICY membership_read ON memberships FOR SELECT USING (
  (
    organization_id IN (SELECT merit_workspace_ids())
    AND (SELECT merit_scope()->>'kind') <> 'discovery'
  )
  OR organization_id IN (SELECT merit_onboarding_ids())
);
--> statement-breakpoint
-- Acceptance inserts the invitee's membership. It does not update one, so a live
-- token has no membership update policy. The read policy still shows an existing
-- membership, which is how acceptance reports a conflict.
CREATE POLICY membership_update ON memberships FOR UPDATE USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
);
--> statement-breakpoint
CREATE POLICY membership_delete ON memberships FOR DELETE USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
);
--> statement-breakpoint
CREATE POLICY membership_insert ON memberships FOR INSERT WITH CHECK (
  (
    (SELECT merit_scope()->>'kind') = 'invitation'
    AND organization_id IN (SELECT merit_onboarding_ids())
    AND merit_live_invitation(organization_id)
  )
  OR (
    (SELECT merit_scope()->>'kind') = 'demo'
    AND user_id = (SELECT merit_scope()->>'userId')
    AND organization_id = (SELECT merit_scope()->>'newId')
    AND EXISTS (
      SELECT 1 FROM app_users u
      WHERE u.id = memberships.user_id AND u.active
    )
  )
);
--> statement-breakpoint
DROP POLICY invitation_access ON organization_invitations;
--> statement-breakpoint
CREATE POLICY invitation_workspace ON organization_invitations FOR ALL USING (
  (SELECT merit_scope()->>'kind') = 'workspace'
  AND organization_id IN (SELECT merit_workspace_ids())
);
--> statement-breakpoint
CREATE POLICY invitation_provision ON organization_invitations FOR ALL USING (
  (SELECT merit_scope()->>'kind') = 'provision'
  AND organization_id IN (SELECT merit_onboarding_ids())
) WITH CHECK (
  (SELECT merit_scope()->>'kind') = 'provision'
  AND organization_id IN (SELECT merit_onboarding_ids())
);
--> statement-breakpoint
CREATE POLICY invitation_token_read ON organization_invitations FOR SELECT USING (
  (SELECT merit_scope()->>'kind') = 'invitation'
  AND token_hash = (SELECT merit_scope()->>'tokenHash')
);
--> statement-breakpoint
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
--> statement-breakpoint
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
