import { createApplicationTools } from "@merit/applications-ai";
import type { ApplicationsService } from "@merit/applications/api";
import type { Actor } from "@merit/auth";
import { createContactTools, type ContactOperations } from "@merit/contacts-ai";
import { createDecisionTools } from "@merit/decisions-ai";
import type { DecisionsService } from "@merit/decisions/api";
import { createWorkspaceTools, type WorkspaceOperations } from "@merit/organizations-ai";
import { createRecommendationTools } from "@merit/recommendations-ai";
import type { RecommendationsService } from "@merit/recommendations/api";
import { createReviewerTools } from "@merit/reviews-ai";
import { createManagerTools } from "@merit/reviews-ai/manager";
import type { ReviewerService, ReviewService } from "@merit/reviews/api";
import { createRoundTools } from "@merit/rounds-ai";
import type { RoundsService } from "@merit/rounds/api";

import type { GrantmakingOperations } from "./operations";
import { createGrantmakingTools } from "./tools";

export type { ApplicationRecordOperations } from "./operations";

export type WorkspaceToolOperations = {
  rounds: RoundsService;
  applications: ApplicationsService;
  reviews: ReviewService;
  reviewer: ReviewerService;
  recommendations: RecommendationsService;
  decisions: DecisionsService;
  grantmaking: GrantmakingOperations;
  contacts: ContactOperations;
  organizations: WorkspaceOperations;
};

const collectWorkspaceTools = <ReviewerTool>(
  actor: Actor,
  ops: WorkspaceToolOperations,
  origin: string,
  reviewerTools: ReviewerTool[],
) => [
  ...createWorkspaceTools(actor, ops.organizations),
  ...createGrantmakingTools(actor, ops.grantmaking, origin),
  ...createRoundTools(actor, ops.rounds),
  ...createApplicationTools(actor, ops.applications),
  ...createManagerTools(actor, ops.reviews, ops.reviewer),
  ...reviewerTools,
  ...createRecommendationTools(actor, ops.recommendations),
  ...createDecisionTools(actor, ops.decisions),
  ...createContactTools(actor, ops.contacts),
];

export const workspaceCatalog = (actor: Actor, ops: WorkspaceToolOperations, origin: string) =>
  collectWorkspaceTools(actor, ops, origin, createReviewerTools(actor, ops.reviewer));

export const assistantWorkspaceCatalog = (
  actor: Actor,
  ops: WorkspaceToolOperations,
  origin: string,
) =>
  collectWorkspaceTools(
    actor,
    ops,
    origin,
    createReviewerTools(actor, ops.reviewer).map((tool) =>
      "forAssistant" in tool ? tool.forAssistant() : tool,
    ),
  );

export type WorkspaceToolName = ReturnType<typeof workspaceCatalog>[number]["name"];

// Workspace tools need a write preview unless declared read-only here.
const reads = [
  "get_application",
  "get_application_content",
  "get_contact",
  "get_funding_round",
  "get_funding_round_closure",
  "get_funding_round_content",
  "get_reviewer_assignment",
  "list_application_history",
  "list_application_reviewers",
  "list_application_reviews",
  "list_applications",
  "list_contact_applications",
  "list_contacts",
  "list_funding_round_history",
  "list_funding_rounds",
  "list_my_reviews",
  "list_reviewer_history",
  "list_team_members",
  "list_workspace_activity",
  "list_workspaces",
  "read_ai_reviews",
  "search_workspace",
] as const satisfies readonly WorkspaceToolName[];

export type ReadOnlyWorkspaceTool = (typeof reads)[number];

const readNames = new Set<WorkspaceToolName>(reads);

export const isWorkspaceRead = (name: WorkspaceToolName) => readNames.has(name);
