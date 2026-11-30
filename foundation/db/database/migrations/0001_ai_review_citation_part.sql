ALTER TABLE "ai_review_citations" ADD COLUMN "part" text;--> statement-breakpoint
ALTER TABLE "ai_review_citations" ADD CONSTRAINT "ai_review_citations_part_check" CHECK ((
        "ai_review_citations"."source" in ('title', 'applicant', 'requested', 'projectPeriod', 'submittedOn')
        and "ai_review_citations"."part" is null
      ) or (
        "ai_review_citations"."source" not in ('title', 'applicant', 'requested', 'projectPeriod', 'submittedOn')
        and ("ai_review_citations"."part" is null or "ai_review_citations"."part" in ('question', 'response'))
      ));