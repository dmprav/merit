import { assert, expect, it, vi } from "vite-plus/test";

import type { ReviewerSummary } from "@merit/reviews/api";

import { testAssistantOperations } from "../../tests/operations";
import { createAssistantCatalog, type AssistantOperations } from "../catalog";

const workspaceSlug = "alder";
const roundId = "b8q3w5j7c2df";
const applicationId = "k7m2p9x4n6rt";
const requestId = "00000000-0000-4000-a000-000000000001";
const commandId = "00000000-0000-4000-a000-000000000002";
const contactId = "00000000-0000-4000-a000-000000000003";
const assignmentId = "00000000-0000-4000-a000-000000000004";
const assessmentId = "00000000-0000-4000-a000-000000000005";
const otherAssignmentId = "00000000-0000-4000-a000-000000000006";
const closureToken = "a".repeat(64);
const endedAt = "2026-10-01T12:00:00.000Z";
const fingerprint = "f".repeat(32);
const title = "Community meals";
const details = { name: "Jo", email: "jo@example.test", affiliation: "" };
const draft = { kind: "revision", reason: "Update", content: { title } };
const reasoning = {
  position: "Defer",
  amount: null,
  reasoning: "More detail",
  observations: [],
};
const reviewerDraft = { ...reasoning, note: "" };
const assessmentContent = { ...reasoning, applicationVersion: 8, criteriaVersion: 9, date: null };
const amount = { currency: "EUR", minorUnits: "4000" } as const;

type ClosureRead = Awaited<ReturnType<AssistantOperations["roundClosure"]["readRoundClosure"]>>;

type PreviewFixtures = {
  withoutDraft?: boolean;
  application?: { withdrawn?: boolean; roundEndedAt?: string; decisionOutcome?: "Fund" };
  roundClosure?: Partial<Extract<ClosureRead, { status: "ok" }>["summary"]>;
  reviewRequest?: { status: "cancelled" };
  contact?: { archived: boolean };
  assignment?: Partial<
    Pick<ReviewerSummary, "hasSubmitted" | "managerEmail" | "notification" | "status">
  >;
};

const setup = (fixtures: PreviewFixtures = {}) => {
  const ops = testAssistantOperations();
  const readWorkspace = vi.fn<AssistantOperations["readWorkspace"]>().mockResolvedValue({
    id: "alder-id",
    slug: workspaceSlug,
    name: "Alder",
    kind: "standard",
    role: "program_manager",
    administration: "none",
    canViewTeam: true,
    canWorkOnGrants: true,
    canAssessGrants: true,
    demoExpiresAt: null,
  });
  const partial = { deep: true, partial: true } as const;
  vi.mocked(ops.grantmaking.readRound, partial).mockResolvedValue({
    status: "ok",
    round: { roundId, title: "Round", preparationRevision: 1 },
  });
  vi.mocked(ops.roundClosure.readRoundClosure).mockResolvedValue({
    status: "ok",
    summary: {
      token: closureToken,
      funded: 1,
      declined: 0,
      committed: amount,
      outstandingReviews: 2,
      unresolved: [],
      endedAt: null,
      endedBy: null,
      conditionsConfirmed: [],
      ...fixtures.roundClosure,
    },
  });
  const outcome = fixtures.application?.decisionOutcome ?? "Fund with conditions";
  vi.mocked(ops.grantmaking.readApplication, partial).mockResolvedValue({
    status: "ok",
    application: {
      applicationId,
      title,
      intakeRevision: 2,
      reviewRevision: 3,
      recommendationRevision: 4,
      decisionRevision: 5,
      withdrawn: fixtures.application?.withdrawn ?? false,
      roundEndedAt: fixtures.application?.roundEndedAt ?? null,
      decision: {
        revision: 5,
        decision: {
          outcome,
          conditions: outcome === "Fund with conditions" ? "Signed venue agreement" : "",
          amount,
        },
      },
      applicationVersion: 8,
      criteriaVersion: 9,
    },
  });
  vi.mocked(ops.applicationRecords.readWorkingRevision, partial).mockResolvedValue({
    status: "ok",
    value: { draft: fixtures.withoutDraft ? null : { ...draft, kind: "revision" }, fingerprint },
  });
  vi.mocked(ops.applicationRecords.readReviewRequest).mockResolvedValue({
    status: "ok",
    value: {
      id: requestId,
      contactId,
      status: "outstanding",
      reviewer: details.name,
      fingerprint,
      ...fixtures.reviewRequest,
    },
  });
  vi.mocked(ops.applicationRecords.readAssessmentVersion).mockResolvedValue({
    status: "ok",
    value: { reviewer: details.name, version: 1 },
  });
  vi.mocked(ops.contacts.getContact).mockResolvedValue({
    status: "ok",
    contact: { contactId, ...details, contactRevision: 6, archived: false, ...fixtures.contact },
  });
  const assignment = {
    id: assignmentId,
    requestId,
    workspaceSlug,
    status: "accepted",
    revision: 7,
    reviewer: details.name,
    applicationTitle: title,
  } as const;
  vi.mocked(ops.managerAssignments.forApplication, partial).mockResolvedValue({
    status: "ok",
    value: [{ ...assignment, ...fixtures.assignment }],
  });
  vi.mocked(ops.applicationRecords.readWithdrawalReviews).mockResolvedValue({
    status: "ok",
    value: { requests: [], assignments: [] },
  });
  vi.mocked(ops.reviewer.read, partial).mockResolvedValue({
    status: "ok",
    value: { assignment, material: {}, draft: { revision: 10 }, assessment: null },
  });
  return createAssistantCatalog({ userId: "manager" }, workspaceSlug, {
    ...ops,
    readWorkspace,
  });
};

const record = (kind: string, id: unknown, version: string) => ({ kind, id, version });

const generatedId: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/);

const proposed = (kind: string) => ({ kind, requestId: generatedId, version: "proposed" });

const round = record("round", roundId, "1");
const intake = record("application", applicationId, "2");
const review = record("application", applicationId, "3");
const contact = record("contact", contactId, "6");
const assignment = record("assignment", assignmentId, "7");
const workingRevision = record("working_revision", applicationId, fingerprint);
const request = record("review_request", requestId, fingerprint);
const reviewerDraftTarget = record("reviewer_draft", assignmentId, "10");

const intakeInput = { applicationId, expectedIntakeRevision: 2 };
const reviewInput = {
  applicationId,
  expectedReviewRevision: 3,
  expectedApplicationVersion: 8,
  expectedCriteriaVersion: 9,
};
const archiveInput = { contactId, expectedContactRevision: 6 };
const assignmentInput = { assignmentId, commandId, expectedRevision: 7 };
const draftInput = { assignmentId, commandId, expectedDraftRevision: 10 };

const example = (
  input: Record<string, unknown>,
  targets: (ReturnType<typeof record> | ReturnType<typeof proposed>)[],
  boundFields: Record<string, unknown> = {},
) => ({ input, targets, boundFields });

const writes = {
  create_funding_round: example({ title }, [proposed("round")], { requestId: generatedId }),
  edit_funding_round: example({ roundId, change: { section: "details", title } }, [round], {
    expectedPreparationRevision: 1,
  }),
  end_funding_round: example({ roundId, expectedToken: closureToken }, [round]),
  confirm_decision_conditions: example({ applicationId, expectedDecisionRevision: 5 }, [
    record("application", applicationId, "5"),
  ]),
  delete_funding_round: example({ roundId, expectedPreparationRevision: 1 }, [round]),
  create_application: example({ roundId, title }, [round, proposed("application")], {
    requestId: generatedId,
  }),
  edit_application: example(
    { applicationId, change: { action: "save_content", content: { title }, contactId } },
    [intake, contact],
    { expectedIntakeRevision: 2 },
  ),
  select_application_contact: example({ applicationId, contactId }, [intake, contact], {
    expectedIntakeRevision: 2,
  }),
  start_application_revision: example({ ...intakeInput, kind: "revision" }, [intake]),
  save_application_revision: example({ ...intakeInput, draft, contactId }, [intake, contact]),
  publish_application_revision: example(intakeInput, [intake, workingRevision]),
  discard_application_revision: example(intakeInput, [intake, workingRevision]),
  mark_application_ready: example(intakeInput, [intake]),
  withdraw_application: example(
    { ...intakeInput, withdrawnOn: "2026-10-01", reason: "Withdrawn" },
    [intake],
  ),
  reinstate_application: example({ ...intakeInput, reason: "Reopened" }, [intake]),
  delete_application: example(intakeInput, [intake]),
  create_contact: example({ details }, [record("contact", generatedId, "new")], {
    contactId: generatedId,
  }),
  update_contact: example({ contactId, details }, [contact]),
  archive_contact: example(archiveInput, [contact]),
  restore_contact: example(archiveInput, [contact]),
  request_review: example({ ...reviewInput, id: commandId, contactId, replacesId: null }, [
    review,
    record("review_request", commandId, "new"),
    contact,
  ]),
  cancel_review_request: example({ ...reviewInput, id: requestId }, [review, request, assignment]),
  record_assessment: example(
    {
      ...reviewInput,
      id: assessmentId,
      contactId,
      requestId,
      previousId: null,
      content: assessmentContent,
    },
    [review, record("assessment", assessmentId, "new"), request, contact],
  ),
  correct_assessment: example(
    { ...reviewInput, id: assessmentId, content: assessmentContent, note: "Updated" },
    [review, record("assessment", assessmentId, "1")],
    { expectedAssessmentVersion: 1 },
  ),
  invite_reviewer: example({ applicationId, requestId, commandId, dueDate: null }, [
    intake,
    request,
    contact,
    record("assignment", commandId, "new"),
  ]),
  manage_reviewer_assignment: example(
    { applicationId, ...assignmentInput, action: "cancel", note: "" },
    [intake, assignment, request],
  ),
  respond_to_review: example({ ...assignmentInput, action: "accept", note: "" }, [assignment]),
  save_reviewer_draft: example({ ...draftInput, draft: reviewerDraft }, [
    reviewerDraftTarget,
    assignment,
  ]),
  submit_reviewer_assessment: example(draftInput, [
    reviewerDraftTarget,
    assignment,
    record("assessment", assignmentId, "new"),
  ]),
  save_recommendation: example(
    {
      applicationId,
      expectedApplicationVersion: 8,
      expectedRecommendationRevision: 4,
      expectedCurrentAssessment: { id: assessmentId, version: 1 },
      recommendation: { position: "Fund", allocation: amount, reasoning: "Strong plan" },
    },
    [record("application", applicationId, "4"), record("assessment", assessmentId, "1")],
  ),
  // The assistant assigns the run's identity and binds the application and criteria versions it shows.
  run_ai_review: example(
    { applicationId },
    [record("application", applicationId, "application version 8, criteria version 9")],
    {
      runId: generatedId,
      expectedApplicationVersion: 8,
      expectedCriteriaVersion: 9,
    },
  ),
  record_committee_decision: example(
    {
      applicationId,
      expectedDecisionRevision: 5,
      outcome: "Fund with conditions",
      amount,
      conditions: "Confirm venue",
      reason: "Strong plan",
      decidedBy: "Committee",
      decisionDate: "2026-10-01",
      changeExplanation: "Correction",
    },
    [record("application", applicationId, "5")],
  ),
};

it("shows the terms on the exact conditional award the manager is confirming", async () => {
  const { preview } = await setup().preview("confirm_decision_conditions", {
    applicationId,
    expectedDecisionRevision: 5,
  });
  expect(preview?.changes).toEqual({ conditionsMet: "Signed venue agreement", amount });
});

it("exercises every write advertised by the workspace assistant", async () => {
  const tools = await setup().list();
  expect(Object.keys(writes).sort()).toEqual(
    tools
      .filter((tool) => tool.write)
      .map((tool) => tool.name)
      .sort(),
  );
});

const stalePrecondition = (value: unknown) => {
  if (typeof value === "number") {
    return value + 1;
  }
  if (typeof value === "string") {
    const first = value.startsWith("a") ? "b" : "a";
    return first + value.slice(1);
  }
  assert(
    value && typeof value === "object" && "version" in value && typeof value.version === "number",
  );
  return { ...value, version: value.version + 1 };
};

it.each(Object.entries(writes))(
  "binds %s to its affected records and revisions",
  async (name, { input, targets, boundFields }) => {
    const catalog = setup();
    const { result, preview } = await catalog.preview(name, input);
    expect(result.status).toBe("ok");
    assert(preview);
    expect(preview.targets.map(({ label: _label, ...identity }) => identity)).toEqual(targets);
    expect(preview.effects.length).toBeGreaterThan(0);
    const bound = { ...input, workspaceSlug, ...boundFields };
    expect(preview.input).toEqual(bound);
    for (const [key, value] of Object.entries(bound)) {
      if (key.startsWith("expected")) {
        const stale = await catalog.preview(name, { ...input, [key]: stalePrecondition(value) });
        expect(stale.result.status, key).toBe("conflict");
        expect(stale.preview).toBeUndefined();
      }
    }
  },
);

it.each(["save_reviewer_draft", "submit_reviewer_assessment"] as const)(
  "records an evidence dependency when previewing %s",
  async (name) => {
    const { result, dependencies } = await setup().preview(name, writes[name].input);

    expect(result.status).toBe("ok");
    expect(dependencies).toEqual([
      { kind: "reviewer" },
      { kind: "assignment", assignmentId, evidence: true, active: true },
    ]);
  },
);

it.each(["publish_application_revision", "discard_application_revision"])(
  "refuses to preview %s when the application has no working revision",
  async (name) => {
    const { result, preview } = await setup({ withoutDraft: true }).preview(name, intakeInput);
    expect(result.status).toBe("conflict");
    expect(preview).toBeUndefined();
  },
);

it("rebases a changed round closure token when refreshing the approval preview", async () => {
  const token = "b".repeat(64);
  const { result, preview } = await setup({ roundClosure: { token } }).preview(
    "end_funding_round",
    writes.end_funding_round.input,
    "refresh",
  );

  expect(result.status).toBe("ok");
  expect(preview?.input.expectedToken).toBe(token);
});

const refusals: {
  name: keyof typeof writes;
  reason: string;
  fixtures?: PreviewFixtures;
  input?: Record<string, unknown>;
  status: string;
}[] = [
  {
    name: "confirm_decision_conditions",
    reason: "the application was withdrawn",
    fixtures: { application: { withdrawn: true } },
    status: "unavailable",
  },
  {
    name: "confirm_decision_conditions",
    reason: "the application's round has ended",
    fixtures: { application: { roundEndedAt: endedAt } },
    status: "unavailable",
  },
  {
    name: "confirm_decision_conditions",
    reason: "the decision has no conditions",
    fixtures: { application: { decisionOutcome: "Fund" } },
    status: "unavailable",
  },
  {
    name: "end_funding_round",
    reason: "the round has already ended",
    fixtures: { roundClosure: { endedAt, endedBy: "Jo" } },
    status: "ended",
  },
  {
    name: "end_funding_round",
    reason: "the round has an unresolved application",
    fixtures: {
      roundClosure: {
        unresolved: [{ publicId: applicationId, title, reason: "undecided", decisionRevision: 0 }],
      },
    },
    status: "unresolved",
  },
  {
    name: "invite_reviewer",
    reason: "the review request was cancelled",
    fixtures: { reviewRequest: { status: "cancelled" } },
    status: "conflict",
  },
  {
    name: "invite_reviewer",
    reason: "the reviewer contact is archived",
    fixtures: { contact: { archived: true } },
    status: "invalid",
  },
  {
    name: "manage_reviewer_assignment",
    reason: "the assignment belongs to another application",
    input: { assignmentId: otherAssignmentId },
    status: "not_found",
  },
  {
    name: "manage_reviewer_assignment",
    reason: "the submission email was already sent",
    fixtures: {
      assignment: {
        status: "submitted",
        hasSubmitted: true,
        notification: "sent",
        managerEmail: "manager@example.test",
      },
    },
    input: { action: "retry_notification" },
    status: "conflict",
  },
];

it.each(refusals)(
  "refuses to preview $name when $reason",
  async ({ name, fixtures, input, status }) => {
    const receipt = setup(fixtures).preview(name, { ...writes[name].input, ...input });

    await expect(receipt).resolves.toMatchObject({ result: { status } });
    expect((await receipt).preview).toBeUndefined();
  },
);
