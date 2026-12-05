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
    },
    managerAssignments: {
      ...ops.managerAssignments,
      forApplication: vi.fn<AssistantOperations["managerAssignments"]["forApplication"]>(),
    },
    applicationRecords: {
      readWorkingRevision:
        vi.fn<AssistantOperations["applicationRecords"]["readWorkingRevision"]>(),
      readReviewRequest: vi.fn<AssistantOperations["applicationRecords"]["readReviewRequest"]>(),
      readAssessmentVersion:
        vi.fn<AssistantOperations["applicationRecords"]["readAssessmentVersion"]>(),
      readWithdrawalReviews:
        vi.fn<AssistantOperations["applicationRecords"]["readWithdrawalReviews"]>(),
    },
  };
};
