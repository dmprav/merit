CREATE TABLE "pending_file_deletions" (
	"object_key" text PRIMARY KEY NOT NULL,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_file_deletions_key_check" CHECK ("pending_file_deletions"."object_key" ~ '^files/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
);
--> statement-breakpoint
ALTER TABLE "application_pdfs" ALTER COLUMN "object_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "application_pdfs" ALTER COLUMN "sha256" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD COLUMN "sample" text;--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD CONSTRAINT "application_pdfs_sample_check" CHECK ("application_pdfs"."sample" IN ('proposal', 'budget', 'revised-budget'));--> statement-breakpoint
ALTER TABLE "application_pdfs" ADD CONSTRAINT "application_pdfs_bytes_check" CHECK ((("application_pdfs"."sample" IS NOT NULL AND "application_pdfs"."object_key" IS NULL AND "application_pdfs"."sha256" IS NULL) OR ("application_pdfs"."sample" IS NULL AND "application_pdfs"."object_key" IS NOT NULL AND "application_pdfs"."sha256" IS NOT NULL)) IS TRUE);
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
--> statement-breakpoint
CREATE TRIGGER application_pdfs_enqueue_deletion
BEFORE DELETE ON application_pdfs
FOR EACH ROW EXECUTE FUNCTION public.merit_enqueue_file_deletion();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.merit_enqueue_file_deletion() FROM PUBLIC;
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
    AND uploader_id = public.merit_scope()->>'userId'
    AND organization_id IN (SELECT public.merit_workspace_ids());
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count > 0;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.merit_discard_staged_pdf(uuid) FROM PUBLIC;