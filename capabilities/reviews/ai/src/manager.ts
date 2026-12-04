import type { Actor } from "@merit/identity";
import type { ReviewService } from "@merit/reviews/api";

import { createAiReviewTools } from "./ai-reviews";
import {
  createManagerAssignmentTools,
  type ManagerAssignmentOperations,
} from "./manager-assignments";
import { createManagerReviewTools } from "./manager-reviews";

export type ManagerReviewOperations = Pick<
  ReviewService,
  "saveReview" | "readAiReviews" | "startAiReviewRun"
>;

export const createManagerTools = (
  actor: Actor,
  reviews: ManagerReviewOperations,
  reviewer: ManagerAssignmentOperations,
) => [
  ...createManagerReviewTools(actor, reviews),
  ...createAiReviewTools(actor, reviews),
  ...createManagerAssignmentTools(actor, reviewer),
];

export { createAiReviewRunTools, type AiReviewRunOperations } from "./ai-reviews";

export type { ManagerAssignmentOperations } from "./manager-assignments";
