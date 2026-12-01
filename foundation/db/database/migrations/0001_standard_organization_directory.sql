CREATE INDEX "organizations_standard_name_idx" ON "organizations" USING btree ("name","id") WHERE "organizations"."kind" = 'standard';
--> statement-breakpoint
-- Provisioning and the operator directory apply only to standard organizations.
-- Creating a standard workspace still works: no row exists yet, so this exclusion
-- does not apply. An existing demo id is not returned.
CREATE OR REPLACE FUNCTION merit_onboarding_ids() RETURNS SETOF text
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
  UNION ALL SELECT scope->>'newId' FROM ctx WHERE scope->>'kind' = 'demo'
  UNION ALL SELECT o.id FROM public.organizations o JOIN public.memberships m ON m.organization_id = o.id, ctx
    WHERE scope->>'kind' = 'demo' AND o.kind = 'demo' AND m.user_id = scope->>'userId'
$$;
--> statement-breakpoint
DROP POLICY operator_directory ON organizations;
--> statement-breakpoint
CREATE POLICY operator_directory ON organizations FOR SELECT USING
  ((SELECT merit_scope()->>'kind') = 'organization_directory' AND kind = 'standard');
--> statement-breakpoint
-- Inserts check the proposed row, not the hidden one. A retried id that already
-- belongs to a demo must pass that check and then conflict, so creation can
-- report the address as taken instead of a row-security error. Reads and updates
-- still use merit_onboarding_ids(), which does not return that demo.
DROP POLICY organization_access ON organizations;
--> statement-breakpoint
CREATE POLICY organization_access ON organizations
  USING (
    (id IN (SELECT merit_workspace_ids()) AND (SELECT merit_scope()->>'kind') <> 'discovery')
    OR id IN (SELECT merit_onboarding_ids())
  )
  WITH CHECK (
    (id IN (SELECT merit_workspace_ids()) AND (SELECT merit_scope()->>'kind') <> 'discovery')
    OR id IN (SELECT merit_onboarding_ids())
    OR (
      (SELECT merit_scope()->>'kind') = 'provision'
      AND id = (SELECT merit_scope()->>'organizationId')
      AND kind = 'standard'
    )
  );
--> statement-breakpoint
CREATE FUNCTION preserve_organization_kind() RETURNS trigger LANGUAGE plpgsql AS $$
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
