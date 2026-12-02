import { vi } from "vite-plus/test";

import type { AiReviewRunOperations } from "@merit/reviews-ai/manager";

import type { ApplicationRecordOperations, WorkspaceToolOperations } from "../workspace";

export const testWorkspaceOperations = (): WorkspaceToolOperations & {
  reviews: AiReviewRunOperations;
  grantmaking: ApplicationRecordOperations;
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
    forApplicationPage: vi.fn<WorkspaceToolOperations["reviewer"]["forApplicationPage"]>(),
    list: vi.fn<WorkspaceToolOperations["reviewer"]["list"]>(),
    read: vi.fn<WorkspaceToolOperations["reviewer"]["read"]>(),
    history: vi.fn<WorkspaceToolOperations["reviewer"]["history"]>(),
    forApplication: vi.fn<WorkspaceToolOperations["reviewer"]["forApplication"]>(),
    invite: vi.fn<WorkspaceToolOperations["reviewer"]["invite"]>(),
    manage: vi.fn<WorkspaceToolOperations["reviewer"]["manage"]>(),
    respond: vi.fn<WorkspaceToolOperations["reviewer"]["respond"]>(),
    saveDraft: vi.fn<WorkspaceToolOperations["reviewer"]["saveDraft"]>(),
    submit: vi.fn<WorkspaceToolOperations["reviewer"]["submit"]>(),
  },
  recommendations: {
    saveRecommendation: vi.fn<WorkspaceToolOperations["recommendations"]["saveRecommendation"]>(),
  },
  decisions: {
    recordDecision: vi.fn<WorkspaceToolOperations["decisions"]["recordDecision"]>(),
  },
  grantmaking: {
    readWorkingRevision: vi.fn<ApplicationRecordOperations["readWorkingRevision"]>(),
    readReviewRequest: vi.fn<ApplicationRecordOperations["readReviewRequest"]>(),
    readAssessmentVersion: vi.fn<ApplicationRecordOperations["readAssessmentVersion"]>(),
    readWithdrawalReviews: vi.fn<ApplicationRecordOperations["readWithdrawalReviews"]>(),
    readRoundClosure: vi.fn<WorkspaceToolOperations["grantmaking"]["readRoundClosure"]>(),
    endRound: vi.fn<WorkspaceToolOperations["grantmaking"]["endRound"]>(),
    confirmDecisionConditions:
      vi.fn<WorkspaceToolOperations["grantmaking"]["confirmDecisionConditions"]>(),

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
