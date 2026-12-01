import { createServerFn } from "@tanstack/react-start";

import { withActor } from "@merit/auth/request";
import { aiReviewRunLookupSchema, aiReviewRunRequestSchema } from "@merit/reviews/api";

export const startAiReviewRun = createServerFn({ method: "POST" })
  .validator(aiReviewRunRequestSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviews.startAiReviewRun(actor, data)),
  );

export const getAiReviewRun = createServerFn({ method: "GET" })
  .validator(aiReviewRunLookupSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviews.getAiReviewRun(actor, data)),
  );

export const cancelAiReviewRun = createServerFn({ method: "POST" })
  .validator(aiReviewRunLookupSchema)
  .handler(({ data, context }) =>
    withActor(context.currentIdentity, (actor) => context.reviews.cancelAiReviewRun(actor, data)),
  );
