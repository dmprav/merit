import type {
  AssistantCitation,
  AssistantDependency,
  AssistantReceipt,
} from "@merit/assistant/tools";
import { sha256Hex } from "@merit/crypto";
import { isWorkspaceRead, type WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

import { activeAssignment } from "./authority";
import { canonicalJson } from "./canonical-json";
import type { ToolInput, ToolSuccess } from "./tool-types";

type Evidence = {
  citations: AssistantCitation[];
  dependencies?: AssistantDependency[];
  result?: AssistantReceipt["result"];
};

type Projections = {
  [Name in WorkspaceToolName]: (
    input: ToolInput<Name>,
    result: ToolSuccess<Name>,
  ) => Evidence | Promise<Evidence>;
};

const snapshot = (value: unknown) => sha256Hex(canonicalJson(value));

const citation = (
  kind: string,
  recordId: string,
  version: string | number,
  label = recordId,
): AssistantCitation => ({
  kind,
  recordId,
  version: String(version),
  label,
});

const observationOnly = () => ({ citations: [] });

const application = (row: ToolSuccess<"list_applications">["applications"][number]) => [
  citation("application", row.applicationId, row.intakeRevision, row.title),
  citation("material", row.applicationId, row.applicationVersion, row.title),
];

const round = (row: ToolSuccess<"list_funding_rounds">["rounds"][number]) =>
  citation("round", row.roundId, row.preparationRevision, row.title);

const contact = (row: ToolSuccess<"get_contact">["contact"]) =>
  citation("contact", row.contactId, row.contactRevision, row.name);

const contactResult: Projections["get_contact"] = (_, result) => ({
  citations: [contact(result.contact)],
});

type Review = ToolSuccess<"read_ai_reviews">["aiReviews"][number];

const aiReview = (review: Review) =>
  citation("ai_review", review.id, review.applicationVersion, `AI review (${review.model})`);

/** A terminal run identifies the saved interpretation and its exact reviewed material version. */
export const savedReviewReceipt = (applicationId: string, review: Review): AssistantReceipt => ({
  result: { status: "ok", applicationId, aiReview: review },
  dependencies: [{ kind: "grants" }],
  citations: [aiReview(review)],
});

const assignment = (row: ToolSuccess<"invite_reviewer">["assignment"]) =>
  citation("assignment", row.id, row.revision, row.applicationTitle);

const managerAssignment = (_: unknown, result: ToolSuccess<"invite_reviewer">) => ({
  citations: [assignment(result.assignment)],
});

type DisclosedAssignment = ToolSuccess<"list_my_reviews">["assignments"][number];

const dependency = (row: DisclosedAssignment): AssistantDependency => ({
  kind: "assignment",
  assignmentId: row.id,
  evidence: row.evidenceAvailable,
  ...(activeAssignment(row.status) && { active: true }),
});

const publicAssignment = ({ evidenceAvailable: _disclosure, ...row }: DisclosedAssignment) => row;

const reviewerPage: Projections["get_reviewer_assignment"] = (_, result) => {
  const { assignment: row, material, criteria, draft, assessment } = result;
  const citations = [assignment(row)];
  if (material !== null) {
    citations.push(
      citation("assigned_material", row.id, row.applicationVersion, row.applicationTitle),
    );
  }
  if (criteria !== null) {
    citations.push(
      citation("assigned_criteria", row.id, row.criteriaVersion, row.applicationTitle),
    );
  }
  if (draft !== null) {
    citations.push(citation("reviewer_draft", row.id, draft.revision, row.applicationTitle));
  }
  if (assessment !== null) {
    citations.push(citation("assessment", assessment.id, assessment.versions.length, row.reviewer));
  }
  return {
    citations,
    dependencies: [dependency(row)],
    result: { ...result, assignment: publicAssignment(row) },
  };
};

const applicationContent: Projections["get_application_content"] = (input, result) => {
  const { section, applicationId, materialVersion, revision, entryId } = input;
  const id = section === "assessment" || section === "review_request" ? entryId : applicationId;
  let version: string | number | undefined = result.fingerprint;
  if (section === "material") {
    version = materialVersion;
  } else if (
    section === "intake_change" ||
    section === "recommendation_change" ||
    section === "decision_change"
  ) {
    version = revision;
  }
  return {
    citations:
      id === undefined || version === undefined ? [] : [citation(section, id, version, section)],
  };
};

const roundContent: Projections["get_funding_round_content"] = (input, result) => {
  const { section, roundId, criteriaVersion, revision } = input;
  let version: string | number | undefined = result.fingerprint;
  if (section === "criteria") {
    version = criteriaVersion ?? result.fingerprint;
  } else if (section === "preparation_change") {
    version = revision;
  }
  return { citations: version === undefined ? [] : [citation(section, roundId, version, section)] };
};

const hashedCitation = async (kind: string, row: { id: string }, label: string) =>
  citation(kind, row.id, await snapshot(row), label);

const evidenceProjections: Projections = {
  archive_contact: contactResult,
  cancel_review_request: observationOnly,
  confirm_decision_conditions: observationOnly,
  correct_assessment: observationOnly,
  create_application: observationOnly,
  create_contact: contactResult,
  create_funding_round: observationOnly,
  delete_application: observationOnly,
  delete_funding_round: observationOnly,
  discard_application_revision: observationOnly,
  edit_application: observationOnly,
  edit_funding_round: observationOnly,
  end_funding_round: observationOnly,
  get_application: (_, result) => ({ citations: application(result.application) }),
  get_application_content: applicationContent,
  get_contact: contactResult,
  get_funding_round: (_, result) => ({ citations: [round(result.round)] }),
  get_funding_round_closure: observationOnly,
  get_funding_round_content: roundContent,
  get_reviewer_assignment: reviewerPage,
  invite_reviewer: managerAssignment,
  list_application_history: (input, result) => ({
    citations: result.entries.map((row) =>
      citation(input.history, input.applicationId, row.revision, row.action),
    ),
  }),
  list_application_reviewers: (_, result) => ({ citations: result.assignments.map(assignment) }),
  list_application_reviews: (_, result) => ({
    citations: result.reviews.map((row) =>
      citation(row.kind, row.id, row.assessmentVersion ?? row.reviewRevision, row.reviewer),
    ),
  }),
  list_applications: (_, result) => ({ citations: result.applications.flatMap(application) }),
  list_contact_applications: (_, result) => ({
    citations: result.applications.flatMap(application),
  }),
  list_contacts: (_, result) => ({ citations: result.contacts.map(contact) }),
  list_funding_round_history: (input, result) => ({
    citations: result.entries.map((row) =>
      citation("round_preparation", input.roundId, row.revision, row.action),
    ),
  }),
  list_funding_rounds: (_, result) => ({ citations: result.rounds.map(round) }),
  list_my_reviews: (_, result) => ({
    citations: result.assignments.map(assignment),
    dependencies: result.assignments.map(dependency),
    result: { ...result, assignments: result.assignments.map(publicAssignment) },
  }),
  list_reviewer_history: async (input, result) => ({
    citations: await Promise.all(
      result.entries.map(async (row) =>
        citation("reviewer_event", input.assignmentId, await snapshot(row), row.action),
      ),
    ),
  }),
  list_team_members: (_, result) => ({
    citations: result.members.map((row) =>
      citation("member", row.membershipId, row.version, row.name ?? row.membershipId),
    ),
  }),
  list_workspace_activity: (_, result) => ({
    citations: result.entries.map((row) =>
      citation("activity", row.id, row.recordedAt, row.action),
    ),
  }),
  list_workspaces: async (_, result) => ({
    citations: await Promise.all(
      result.workspaces.map((row) => hashedCitation("workspace", row, row.name)),
    ),
  }),
  manage_reviewer_assignment: managerAssignment,
  mark_application_ready: observationOnly,
  publish_application_revision: observationOnly,
  read_ai_reviews: (_, result) => ({ citations: result.aiReviews.map(aiReview) }),
  record_assessment: observationOnly,
  record_committee_decision: observationOnly,
  reinstate_application: observationOnly,
  request_review: observationOnly,
  respond_to_review: (_, result) => ({
    citations: [assignment(result.assignment)],
    dependencies: [dependency(result.assignment)],
    result: { ...result, assignment: publicAssignment(result.assignment) },
  }),
  restore_contact: contactResult,
  run_ai_review: (_, { run }) => ({
    citations: run.state === "saved" ? [aiReview(run.review)] : [],
  }),
  save_application_revision: observationOnly,
  save_recommendation: observationOnly,
  save_reviewer_draft: observationOnly,
  search_workspace: async (_, result) => ({
    citations: await Promise.all([
      ...result.rounds.results.map((row) => hashedCitation("round_search", row, row.title)),
      ...result.applications.results.map((row) =>
        hashedCitation("application_search", row, row.title),
      ),
    ]),
  }),
  select_application_contact: observationOnly,
  start_application_revision: observationOnly,
  submit_reviewer_assessment: observationOnly,
  update_contact: contactResult,
  withdraw_application: observationOnly,
};

type Address = {
  assignmentId?: string;
  applicationId?: string;
  roundId?: string;
  contactId?: string | null;
  workspaceSlug: string;
};

export const describeSuccess = async <Name extends WorkspaceToolName>(
  name: Name,
  access: Exclude<AssistantDependency["kind"], "assignment">,
  input: ToolInput<Name>,
  success: ToolSuccess<Name>,
  workspaceSlug: string,
  sourceInput: Record<string, unknown> = input,
): Promise<AssistantReceipt> => {
  const {
    citations,
    dependencies = [],
    result = success,
  } = await evidenceProjections[name](input, success);
  const address: Address = { ...input, workspaceSlug };
  const recordId =
    address.assignmentId ??
    address.applicationId ??
    address.roundId ??
    address.contactId ??
    workspaceSlug;
  const bound = { ...sourceInput, workspaceSlug };
  // Current totals, relationships, and comparisons can move independently of the record's revision.
  if (
    isWorkspaceRead(name) &&
    name !== "get_application_content" &&
    name !== "get_funding_round_content"
  ) {
    citations.unshift(
      citation(
        "observation",
        recordId,
        await snapshot({ name, input: bound, result }),
        name.replaceAll("_", " ") + " (observed result)",
      ),
    );
  }
  if (!citations.length) {
    citations.push(citation(name, recordId, await snapshot({ input: bound, result }), name));
  }
  return { result, citations, dependencies: [{ kind: access }, ...dependencies] };
};
