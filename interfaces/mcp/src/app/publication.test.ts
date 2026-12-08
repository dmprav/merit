import { expect, it } from "vite-plus/test";

import type { McpScope } from "../contracts";
import { publication } from "./publication";
import type { McpToolName } from "./tools";

const readHints = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const changeHints = { ...readHints, readOnlyHint: false, destructiveHint: true };
const createHints = { ...changeHints, destructiveHint: false };
const notifyHints = { ...changeHints, openWorldHint: true };

const workspaceRead = { scope: "workspace:read", annotations: readHints } as const;
const grantsWrite = { scope: "grants:write", annotations: changeHints } as const;
const grantsCreate = { scope: "grants:write", annotations: createHints } as const;
const grantsNotify = { scope: "grants:write", annotations: notifyHints } as const;
const reviewsRead = { scope: "reviews:read", annotations: readHints } as const;
const reviewsWrite = { scope: "reviews:write", annotations: changeHints } as const;
const reviewsNotify = { scope: "reviews:write", annotations: notifyHints } as const;
const demoCreate = { scope: "onboarding:write", annotations: createHints } as const;
const aiReviewCreate = {
  scope: "grants:write",
  annotations: { ...createHints, openWorldHint: true },
} as const;

const expectedPublication = {
  archive_contact: grantsWrite,
  cancel_ai_review_run: grantsWrite,
  cancel_review_request: grantsWrite,
  confirm_decision_conditions: grantsWrite,
  correct_assessment: grantsWrite,
  create_application: grantsCreate,
  create_contact: grantsCreate,
  create_funding_round: grantsCreate,
  delete_application: grantsWrite,
  delete_funding_round: grantsWrite,
  discard_application_revision: grantsWrite,
  edit_application: grantsWrite,
  edit_funding_round: grantsWrite,
  end_funding_round: grantsWrite,
  get_ai_review_run: workspaceRead,
  get_application: workspaceRead,
  get_application_content: workspaceRead,
  get_contact: workspaceRead,
  get_funding_round: workspaceRead,
  get_funding_round_closure: workspaceRead,
  get_funding_round_content: workspaceRead,
  get_reviewer_assignment: reviewsRead,
  invite_reviewer: grantsNotify,
  list_application_history: workspaceRead,
  list_application_reviewers: workspaceRead,
  list_application_reviews: workspaceRead,
  list_applications: workspaceRead,
  list_contact_applications: workspaceRead,
  list_contacts: workspaceRead,
  list_funding_round_history: workspaceRead,
  list_funding_rounds: workspaceRead,
  list_my_reviews: reviewsRead,
  list_reviewer_history: workspaceRead,
  list_team_members: workspaceRead,
  list_workspace_activity: workspaceRead,
  list_workspaces: workspaceRead,
  manage_reviewer_assignment: grantsNotify,
  mark_application_ready: grantsWrite,
  publish_application_revision: grantsWrite,
  read_ai_reviews: workspaceRead,
  record_assessment: grantsWrite,
  record_committee_decision: grantsWrite,
  reinstate_application: grantsWrite,
  request_review: grantsWrite,
  respond_to_review: reviewsWrite,
  restore_contact: grantsWrite,
  run_ai_review: aiReviewCreate,
  save_application_revision: grantsWrite,
  save_recommendation: grantsWrite,
  save_reviewer_draft: reviewsWrite,
  search_workspace: workspaceRead,
  select_application_contact: grantsWrite,
  start_application_revision: grantsWrite,
  start_demo: demoCreate,
  submit_reviewer_assessment: reviewsNotify,
  update_contact: grantsWrite,
  withdraw_application: grantsWrite,
} satisfies Record<McpToolName, { scope: McpScope; annotations: typeof readHints }>;

it("publishes the required scope and safety annotations for every tool", () => {
  expect(Object.keys(publication).sort()).toEqual(Object.keys(expectedPublication).sort());
  expect(publication).toStrictEqual(expectedPublication);
});
