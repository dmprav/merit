import type { ReadOnlyWorkspaceTool, WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

import { assignmentDelivery, invitationDelivery } from "./delivery";
import * as evidence from "./evidence";
import type { Access, AssistantPolicy, WritePreview } from "./registration";
import { cancelReviewOutcome, readReviewOutcome } from "./review-run";
import type { ToolInput } from "./tool-types";
import {
  aiReviewPreview,
  assignmentPreview,
  cancelReviewPreview,
  correctAssessmentPreview,
  invitationPreview,
  managerAssignmentPreview,
  recommendationPreview,
  recordAssessmentPreview,
  requestReviewPreview,
  withdrawalPreview,
} from "./write-preview/preview-reviews";
import {
  application,
  confirmConditions,
  contactStatus,
  editedContact,
  linkedContact,
  newContact,
  proposed,
  round,
  workingRevision,
  roundClosure,
} from "./write-preview/preview-targets";

const read = <Project>(access: Access, project: Project) => ({ access, preview: null, project });

const write = <Steps extends WritePreview<never>>(access: Access, ...preview: Steps) => ({
  access,
  preview,
  project: evidence.observationOnly,
});

const intake = application("intakeRevision");
const changeContactStatus = { ...write("grants", contactStatus), project: evidence.contactResult };
const changeWorkingRevision = write("grants", application("intakeRevision", workingRevision));
const changeRound = write("grants", round(true));

export const assistantPolicy = {
  archive_contact: changeContactStatus,
  cancel_review_request: write("grants", application("reviewRevision", cancelReviewPreview)),
  confirm_decision_conditions: write("grants", confirmConditions),
  correct_assessment: write("grants", application("reviewRevision", correctAssessmentPreview)),
  create_application: {
    ...write("grants", round(false), proposed("application")),
    generatedId: { key: "requestId", retry: "keep" },
    description:
      "Propose partial application intake in roundId. Requested amount is a decimal EUR string. Leave it blank if unknown. Assign each initial answer a questionId UUID and reuse it on retry.",
  },
  create_contact: {
    ...write("grants", newContact),
    project: evidence.contactResult,
    generatedId: { key: "contactId", retry: "keep" },
    description: "Propose a new shared contact.",
  },
  create_funding_round: {
    ...write("grants", proposed("round")),
    generatedId: { key: "requestId", retry: "keep" },
    description:
      "Propose a funding round. Budget is an optional decimal EUR string. Supply budgetReason with the initial budget to record its reason in budget history. Use purpose for the round's grantmaking aims.",
  },
  delete_application: write("grants", intake),
  delete_funding_round: changeRound,
  discard_application_revision: changeWorkingRevision,
  edit_application: write("grants", intake, editedContact),
  edit_funding_round: changeRound,
  end_funding_round: write("grants", round(false), roundClosure),
  get_application: read("grants", evidence.applicationRecord),
  get_application_content: read("grants", evidence.applicationContent),
  get_contact: read("grants", evidence.contactResult),
  get_funding_round: read("grants", evidence.roundRecord),
  get_funding_round_closure: read("grants", evidence.observationOnly),
  get_funding_round_content: read("grants", evidence.roundContent),
  get_reviewer_assignment: read("reviewer", evidence.reviewerPage),
  invite_reviewer: {
    ...write("grants", application("context", invitationPreview)),
    project: evidence.managerAssignment,
    onSuccess: invitationDelivery,
  },
  list_application_history: read("grants", evidence.applicationHistory),
  list_application_reviewers: read("grants", evidence.assignments),
  list_application_reviews: read("grants", evidence.reviews),
  list_applications: read("grants", evidence.applications),
  list_contact_applications: read("grants", evidence.contactApplications),
  list_contacts: read("grants", evidence.contacts),
  list_funding_round_history: read("grants", evidence.roundHistory),
  list_funding_rounds: read("grants", evidence.rounds),
  list_my_reviews: {
    ...read("reviewer", evidence.ownAssignments),
    description: "List your review assignments in this workspace. Pass nextPage to continue.",
  },
  list_reviewer_history: read("grants", evidence.reviewerHistory),
  list_team_members: read("team", evidence.members),
  list_workspace_activity: read("grants", evidence.activity),
  list_workspaces: {
    ...read("membership", evidence.workspaces),
    workspaceDiscovery: true,
    description: "Show the workspace this conversation belongs to.",
  },
  manage_reviewer_assignment: {
    ...write("grants", application("context", managerAssignmentPreview)),
    project: evidence.managerAssignment,
    onSuccess: assignmentDelivery,
  },
  mark_application_ready: write("grants", intake),
  publish_application_revision: changeWorkingRevision,
  read_ai_reviews: read("grants", evidence.aiReviews),
  record_assessment: write(
    "grants",
    application("reviewRevision", recordAssessmentPreview),
    linkedContact,
  ),
  record_committee_decision: write(
    "grants",
    application<ToolInput<"record_committee_decision">>(
      "decisionRevision",
      (_ctx, preview, input, title) => {
        preview.effects.push(`record committee decision (${input.outcome}): ${title}`);
      },
    ),
  ),
  reinstate_application: write("grants", intake),
  request_review: write(
    "grants",
    application("reviewRevision", requestReviewPreview),
    linkedContact,
  ),
  respond_to_review: {
    ...write("reviewer", assignmentPreview("respond")),
    project: evidence.reviewerResponse,
  },
  restore_contact: changeContactStatus,
  run_ai_review: {
    ...write("grants", application("material", aiReviewPreview)),
    project: evidence.acceptedRun,
    generatedId: { key: "runId", retry: "mint" },
    reviewRun: { read: readReviewOutcome, cancel: cancelReviewOutcome },
    description:
      "Propose an AI review of this application's material against its round criteria. The manager approves the preview before Merit sends the material. The assistant reports the completed review in this conversation.",
    onSuccess: (_input, _result, observation) => ({ ...observation, kind: "reviewing" }),
  },
  save_application_revision: write("grants", intake, linkedContact),
  save_recommendation: write(
    "grants",
    application("recommendationRevision", recommendationPreview),
  ),
  save_reviewer_draft: write("reviewer", assignmentPreview("save_draft")),
  search_workspace: read("grants", evidence.searchMatches),
  select_application_contact: write("grants", intake, linkedContact),
  start_application_revision: write("grants", intake),
  submit_reviewer_assessment: write("reviewer", assignmentPreview("submit")),
  update_contact: { ...write("grants", linkedContact), project: evidence.contactResult },
  withdraw_application: write("grants", application("intakeRevision", withdrawalPreview)),
} satisfies {
  [Name in WorkspaceToolName]: AssistantPolicy<Name> & {
    preview: Name extends ReadOnlyWorkspaceTool
      ? null
      : NonNullable<AssistantPolicy<Name>["preview"]>;
  };
};
