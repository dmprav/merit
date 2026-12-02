import type { z } from "zod";

import { defineActorTool } from "@merit/ai";
import { cursorPage } from "@merit/ai/contracts";
import type { Actor } from "@merit/auth";
import {
  type ReviewerService,
  reviewerAddressSchema,
  reviewerAssignmentsPageInput,
  reviewerActionSchema,
  saveReviewerDraftSchema,
  submitReviewerSchema,
} from "@merit/reviews/api";

import {
  disclosedSummarySchema,
  reviewerErrorSchema,
  reviewerSavedSchema,
  reviewerListSchema,
  reviewerPageSchema,
  reviewerRevisionSchema,
} from "./assignments";

// The assistant keeps the query's disclosure fact alongside each visible assignment until it
// builds the receipt. Public workspace tools strip that internal field at their output boundary.
const defineReviewerTool = <
  Name extends string,
  Input,
  Public extends { status: "ok" },
  Internal extends Public,
>(
  actor: Actor,
  name: Name,
  contract: {
    inputSchema: z.ZodType<Input>;
    outputSchema: z.ZodType<Public>;
    errorSchema: typeof reviewerErrorSchema;
    description: string;
  },
  assistantSchema: z.ZodType<Internal>,
  operation: (input: Input) => Promise<NoInfer<Internal> | z.output<typeof reviewerErrorSchema>>,
) => ({
  ...defineActorTool(actor, name, contract, operation),
  forAssistant: () =>
    defineActorTool(actor, name, { ...contract, outputSchema: assistantSchema }, operation),
});

const reviewPageSchema = reviewerListSchema.extend({
  nextPage: reviewerAssignmentsPageInput.required({ after: true }).nullable(),
});

const reviewerReads = (actor: Actor, reviewer: Pick<ReviewerService, "listPage" | "read">) =>
  [
    defineReviewerTool(
      actor,
      "list_my_reviews",
      {
        errorSchema: reviewerErrorSchema,
        inputSchema: reviewerAssignmentsPageInput,
        outputSchema: reviewPageSchema,
        description:
          "List your own review assignments in current qualifying workspace memberships. Pass workspaceSlug for My work in one workspace; omit it for the existing cross-workspace listing. Pass nextPage to this tool.",
      },
      reviewPageSchema.extend({ assignments: disclosedSummarySchema.array() }),
      async (input) => {
        const result = await reviewer.listPage(actor, input);
        return result.status === "ok"
          ? { status: "ok" as const, ...cursorPage(input, result.value) }
          : result;
      },
    ),
    defineReviewerTool(
      actor,
      "get_reviewer_assignment",
      {
        errorSchema: reviewerErrorSchema,
        inputSchema: reviewerAddressSchema,
        outputSchema: reviewerPageSchema,
        description:
          "Read your assignment, assigned evidence, criteria, private draft, and submitted versions. Evidence is unavailable until acceptance. Preserve assignment.revision and draft.revision for writes. Draft amounts are decimal strings. Submitted assessment amounts use { minorUnits, currency } or null when unstated.",
      },
      reviewerPageSchema.extend({ assignment: disclosedSummarySchema }),
      async (input) => {
        const result = await reviewer.read(actor, input);
        return result.status === "ok" ? { status: "ok" as const, ...result.value } : result;
      },
    ),
  ] as const;

const reviewerWrites = (
  actor: Actor,
  reviewer: Pick<ReviewerService, "respond" | "saveDraft" | "submit">,
) =>
  [
    defineReviewerTool(
      actor,
      "respond_to_review",
      {
        errorSchema: reviewerErrorSchema,
        inputSchema: reviewerActionSchema,
        outputSchema: reviewerSavedSchema,
        description:
          "Accept or decline your assignment, withdraw before submission using decline, or report a conflict with a note. Acceptance verifies your invited email; reporting a conflict pauses access. Preserve expectedRevision and commandId on retry.",
      },
      reviewerSavedSchema.extend({ assignment: disclosedSummarySchema }),
      async (input) => {
        const result = await reviewer.respond(actor, input);
        return result.status === "ok"
          ? { status: "ok" as const, assignment: result.value }
          : result;
      },
    ),
    defineActorTool(
      actor,
      "save_reviewer_draft",
      {
        errorSchema: reviewerErrorSchema,
        inputSchema: saveReviewerDraftSchema,
        outputSchema: reviewerRevisionSchema,
        description:
          "Save your private draft against expectedDraftRevision. Amount is a decimal EUR string. For an amendment include an explanation in draft.note. Reuse commandId and the original revision after an unconfirmed save. Managers cannot read this draft.",
      },
      async (input) => {
        const result = await reviewer.saveDraft(actor, input);
        return result.status === "ok"
          ? { status: "ok" as const, draftRevision: result.value.revision }
          : result;
      },
    ),
    defineActorTool(
      actor,
      "submit_reviewer_assessment",
      {
        errorSchema: reviewerErrorSchema,
        inputSchema: submitReviewerSchema,
        outputSchema: reviewerRevisionSchema,
        description:
          "Submit your saved draft or amendment against expectedDraftRevision. Records you as author. The manager can read each version. Submission email is rate-limited. Requires position and reasoning; funding positions require a positive amount. Amendments require a note. Reuse commandId on retry. Call get_reviewer_assignment for assignment.notification, the delivery status of the latest queued submission email (null if none was queued).",
      },
      async (input) => {
        const result = await reviewer.submit(actor, input);
        return result.status === "ok"
          ? { status: "ok" as const, draftRevision: result.value.revision }
          : result;
      },
    ),
  ] as const;

export type ReviewerToolOperations = Pick<
  ReviewerService,
  "listPage" | "read" | "respond" | "saveDraft" | "submit"
>;

export const createReviewerTools = (actor: Actor, reviewer: ReviewerToolOperations) => [
  ...reviewerReads(actor, reviewer),
  ...reviewerWrites(actor, reviewer),
];
