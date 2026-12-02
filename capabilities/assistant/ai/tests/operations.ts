import { vi } from "vite-plus/test";

import { testWorkspaceOperations } from "@merit/grantmaking-ai/testing/workspace";

import type { AssistantOperations } from "../src/operations";

export const testAssistantOperations = (): Omit<AssistantOperations, "readWorkspace"> => {
  const ops = testWorkspaceOperations();
  return {
    ...ops,
    reviews: { ...ops.reviews, aiReviewProvider: { provider: "OpenAI", model: "merit-test" } },
    reviewer: {
      ...ops.reviewer,
      assignmentAuthority: vi.fn<AssistantOperations["reviewer"]["assignmentAuthority"]>(),
      forApplication: vi.fn<AssistantOperations["reviewer"]["forApplication"]>(),
    },
    grantmaking: {
      ...ops.grantmaking,
      readWorkingRevision: vi.fn<AssistantOperations["grantmaking"]["readWorkingRevision"]>(),
      readReviewRequest: vi.fn<AssistantOperations["grantmaking"]["readReviewRequest"]>(),
      readAssessmentVersion: vi.fn<AssistantOperations["grantmaking"]["readAssessmentVersion"]>(),
      readWithdrawalReviews: vi.fn<AssistantOperations["grantmaking"]["readWithdrawalReviews"]>(),
    },
  };
};
