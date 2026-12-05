import { createServerFn } from "@tanstack/react-start";

import { withActor } from "@merit/auth/request";
import { reviewerHistoryInput } from "@merit/reviews/api";
import {
  reviewerAddressSchema,
  reviewerListInput,
  reviewerApplicationSchema,
  inviteReviewerSchema,
  manageReviewerSchema,
  reviewerActionSchema,
  saveReviewerDraftSchema,
  submitReviewerSchema,
} from "@merit/reviews/api";

export const listReviewerAssignments = createServerFn({ method: "GET" })
  .validator(reviewerListInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) => context.reviewer.list(actor, data)),
  );
export const readReviewerAssignment = createServerFn({ method: "GET" })
  .validator(reviewerAddressSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviewer.read(actor, data)),
  );
export const applicationReviewers = createServerFn({ method: "GET" })
  .validator(reviewerApplicationSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) =>
      context.managerAssignments.forApplication(actor, data),
    ),
  );
export const inviteReviewer = createServerFn({ method: "POST" })
  .validator(inviteReviewerSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.managerAssignments.invite(actor, data)),
  );
export const manageReviewer = createServerFn({ method: "POST" })
  .validator(manageReviewerSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.managerAssignments.manage(actor, data)),
  );
export const respondToReview = createServerFn({ method: "POST" })
  .validator(reviewerActionSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviewer.respond(actor, data)),
  );
export const saveReviewerDraft = createServerFn({ method: "POST" })
  .validator(saveReviewerDraftSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviewer.saveDraft(actor, data)),
  );
export const submitReviewerAssessment = createServerFn({ method: "POST" })
  .validator(submitReviewerSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviewer.submit(actor, data)),
  );

export const readReviewerHistory = createServerFn({ method: "GET" })
  .validator(reviewerHistoryInput)
  .handler(({ context, data }) =>
    withActor(context.currentIdentity, (actor) => context.managerAssignments.history(actor, data)),
  );
