import { vi } from "vite-plus/test";

import type { AiReviewRunOperations } from "@merit/reviews-ai/manager";

import type { WorkspaceToolOperations } from "../workspace";

export const testWorkspaceOperations = (): WorkspaceToolOperations & {
  reviews: AiReviewRunOperations;
} => ({
  rounds: {
    createRound: vi.fn<WorkspaceToolOperations["rounds"]["createRound"]>(),
    editRound: vi.fn<WorkspaceToolOperations["rounds"]["editRound"]>(),
    deleteRound: vi.fn<WorkspaceToolOperations["rounds"]["deleteRound"]>(),
  },
  applications: {
    createApplication: vi.fn<WorkspaceToolOperations["applications"]["createApplication"]>(),
    editApplication: vi.fn<WorkspaceToolOperations["applications"]["editApplication"]>(),
    selectContact: vi.fn<WorkspaceToolOperations["applications"]["selectContact"]>(),
  },
  reviews: {
    saveReview: vi.fn<WorkspaceToolOperations["reviews"]["saveReview"]>(),
    startAiReviewRun: vi.fn<WorkspaceToolOperations["reviews"]["startAiReviewRun"]>(),
    getAiReviewRun: vi.fn<AiReviewRunOperations["getAiReviewRun"]>(),
    cancelAiReviewRun: vi.fn<AiReviewRunOperations["cancelAiReviewRun"]>(),
    readAiReviews: vi.fn<WorkspaceToolOperations["reviews"]["readAiReviews"]>(),
  },
  reviewer: {
    listPage: vi.fn<WorkspaceToolOperations["reviewer"]["listPage"]>(),
    read: vi.fn<WorkspaceToolOperations["reviewer"]["read"]>(),
    respond: vi.fn<WorkspaceToolOperations["reviewer"]["respond"]>(),
    saveDraft: vi.fn<WorkspaceToolOperations["reviewer"]["saveDraft"]>(),
    submit: vi.fn<WorkspaceToolOperations["reviewer"]["submit"]>(),
  },
  managerAssignments: {
    forApplicationPage:
      vi.fn<WorkspaceToolOperations["managerAssignments"]["forApplicationPage"]>(),
    history: vi.fn<WorkspaceToolOperations["managerAssignments"]["history"]>(),
    invite: vi.fn<WorkspaceToolOperations["managerAssignments"]["invite"]>(),
    manage: vi.fn<WorkspaceToolOperations["managerAssignments"]["manage"]>(),
  },
  recommendations: {
    saveRecommendation: vi.fn<WorkspaceToolOperations["recommendations"]["saveRecommendation"]>(),
  },
  decisions: {
    recordDecision: vi.fn<WorkspaceToolOperations["decisions"]["recordDecision"]>(),
  },
  roundClosure: {
    readRoundClosure: vi.fn<WorkspaceToolOperations["roundClosure"]["readRoundClosure"]>(),
    endRound: vi.fn<WorkspaceToolOperations["roundClosure"]["endRound"]>(),
    confirmDecisionConditions:
      vi.fn<WorkspaceToolOperations["roundClosure"]["confirmDecisionConditions"]>(),
  },
  grantmaking: {
    listRoundSummaries: vi.fn<WorkspaceToolOperations["grantmaking"]["listRoundSummaries"]>(),
    readRound: vi.fn<WorkspaceToolOperations["grantmaking"]["readRound"]>(),
    listApplications: vi.fn<WorkspaceToolOperations["grantmaking"]["listApplications"]>(),
    readApplication: vi.fn<WorkspaceToolOperations["grantmaking"]["readApplication"]>(),
    listReviews: vi.fn<WorkspaceToolOperations["grantmaking"]["listReviews"]>(),
    roundContent: vi.fn<WorkspaceToolOperations["grantmaking"]["roundContent"]>(),
    applicationContent: vi.fn<WorkspaceToolOperations["grantmaking"]["applicationContent"]>(),
    roundHistory: vi.fn<WorkspaceToolOperations["grantmaking"]["roundHistory"]>(),
    applicationHistory: vi.fn<WorkspaceToolOperations["grantmaking"]["applicationHistory"]>(),
    listWorkspaceActivity: vi.fn<WorkspaceToolOperations["grantmaking"]["listWorkspaceActivity"]>(),
    searchWorkspace: vi.fn<WorkspaceToolOperations["grantmaking"]["searchWorkspace"]>(),
    recordUrl: vi.fn<WorkspaceToolOperations["grantmaking"]["recordUrl"]>(
      (workspaceSlug, kind, id) =>
        `http://localhost:3000/app/${workspaceSlug}/${kind === "round" ? "rounds" : "applications"}/${id}`,
    ),
    listContactApplications:
      vi.fn<WorkspaceToolOperations["grantmaking"]["listContactApplications"]>(),
  },
  contacts: {
    listContactSummaries: vi.fn<WorkspaceToolOperations["contacts"]["listContactSummaries"]>(),
    getContact: vi.fn<WorkspaceToolOperations["contacts"]["getContact"]>(),
    changeContact: vi.fn<WorkspaceToolOperations["contacts"]["changeContact"]>(),
  },
  organizations: {
    workspaceHomeUrl: vi.fn<WorkspaceToolOperations["organizations"]["workspaceHomeUrl"]>(),
    workspacesPage: vi.fn<WorkspaceToolOperations["organizations"]["workspacesPage"]>(),
    membersPage: vi.fn<WorkspaceToolOperations["organizations"]["membersPage"]>(),
  },
});
