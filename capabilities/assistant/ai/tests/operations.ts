import { testWorkspaceOperations as workspaceOperations } from "@merit/grantmaking-ai/testing/workspace";
import type { ReviewService } from "@merit/reviews/api";

export const testAssistantOperations = () => {
  const ops = workspaceOperations();
  const reviews: ReviewService = {
    ...ops.reviews,
    aiReviewProvider: { provider: "OpenAI", model: "merit-test" },
  };
  return { ...ops, reviews };
};
