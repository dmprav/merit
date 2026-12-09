import { assert, expect, it, vi } from "vite-plus/test";

import { workspaceCatalog } from "@merit/grantmaking-ai/workspace";
import {
  aiReviewEntrySchema,
  assessmentInputSchema,
  emptyReviewerDraft,
  reviewRevisionSchema,
} from "@merit/reviews/domain";

import { testAssistantOperations } from "../tests/operations";
import { createAssistantCatalog, type AssistantOperations } from "./catalog";
import { describeSuccess, roundRecord } from "./evidence";
import type { ToolSuccess } from "./tool-types";

const actor = { userId: "manager" };
const workspaceSlug = "alder";
const workspace = {
  id: "alder-id",
  slug: workspaceSlug,
  name: "Alder",
  kind: "standard",
  role: "program_manager",
  administration: "none",
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
  demoExpiresAt: null,
} as const;
const contactId = "00000000-0000-4000-a000-000000000001";
const applicationId = "k7m2p9x4n6rt";
const requestId = "00000000-0000-4000-a000-000000000002";
const commandId = "00000000-0000-4000-a000-000000000003";

const setup = () => {
  const ops = {
    ...testAssistantOperations(),
    readWorkspace: vi.fn<AssistantOperations["readWorkspace"]>().mockResolvedValue(workspace),
  };
  vi.mocked(ops.organizations.workspaceHomeUrl).mockReturnValue("https://merit.test/app/alder");
  const catalog = createAssistantCatalog(actor, workspaceSlug, ops);
  return { ops, catalog };
};

it("advertises every workspace tool with the provider's input schema and filters by the current actor", async () => {
  const { ops, catalog } = setup();
  const tools = await catalog.list();
  expect(tools.map((tool) => tool.name).sort()).toEqual(
    workspaceCatalog(actor, ops)
      .map(({ name }) => name)
      .sort(),
  );
  expect(tools.find((tool) => tool.name === "invite_reviewer")).toMatchObject({
    write: true,
    inputSchema: { type: "object", properties: { requestId: { type: "string" } } },
  });
  for (const tool of tools) {
    expect(tool.inputSchema.properties).not.toHaveProperty("workspaceSlug");
  }
  expect(tools.find((tool) => tool.name === "list_my_reviews")?.description).toContain(
    "in this workspace",
  );
  expect(tools.find((tool) => tool.name === "list_workspaces")?.description).toContain(
    "this conversation",
  );
  ops.readWorkspace.mockResolvedValue({
    ...workspace,
    role: "reviewer",
    canWorkOnGrants: false,
    canViewTeam: false,
  });
  expect((await catalog.list()).map((tool) => tool.name).sort()).toEqual([
    "get_reviewer_assignment",
    "list_my_reviews",
    "list_workspaces",
    "respond_to_review",
    "save_reviewer_draft",
    "submit_reviewer_assessment",
  ]);
  expect((await catalog.read("get_application", { applicationId })).result.status).toBe(
    "forbidden",
  );
  expect(ops.grantmaking.readApplication).not.toHaveBeenCalled();
});

it("records team access for a member's team read and rechecks it after a role change", async () => {
  const { ops, catalog } = setup();
  const member = {
    ...workspace,
    role: "member",
    canWorkOnGrants: false,
    canAssessGrants: false,
  } as const;
  ops.readWorkspace.mockResolvedValue(member);
  vi.mocked(ops.organizations.membersPage).mockResolvedValue({
    status: "ok",
    value: { members: [], nextCursor: null },
  });
  const names = (await catalog.list()).map((tool) => tool.name);
  expect(names).toContain("list_team_members");
  expect(names).not.toContain("list_my_reviews");
  expect(names).not.toContain("respond_to_review");
  expect(await catalog.permits([{ kind: "reviewer" }])).toBe(false);
  const receipt = await catalog.read("list_team_members", {});
  expect(receipt.result.status).toBe("ok");
  expect(receipt.dependencies).toEqual([{ kind: "team" }]);
  expect(await catalog.permits(receipt.dependencies)).toBe(true);
  ops.readWorkspace.mockResolvedValue({
    ...member,
    role: "reviewer",
    canViewTeam: false,
    canAssessGrants: true,
  });
  expect(await catalog.permits(receipt.dependencies)).toBe(false);
});

it("keeps a caller's edits to provider schemas private to that listing", async () => {
  const first = await setup().catalog.list();
  const tool = first.find((item) => item.name === "invite_reviewer");
  assert.isDefined(tool);
  tool.inputSchema.properties = {};

  const second = await setup().catalog.list();
  expect(second.find((item) => item.name === tool.name)?.inputSchema.properties).toHaveProperty(
    "requestId",
  );
});

it("keeps discovery, continuations and assignment reads inside the chat workspace", async () => {
  const { ops, catalog } = setup();
  expect((await catalog.read("list_workspaces", {})).result).toMatchObject({
    workspaces: [{ slug: "alder" }],
    nextPage: null,
  });
  expect(ops.organizations.workspacesPage).not.toHaveBeenCalled();
  vi.mocked(ops.reviewer.listPage).mockImplementation(async (reader, input) => {
    if (reader.userId !== actor.userId || input.workspaceSlug !== workspaceSlug) {
      return { status: "not_found" };
    }
    return {
      status: "ok",
      value: {
        assignments: [reviewerAssignment(requestId, "invited", false)],
        nextCursor: requestId,
      },
    };
  });
  expect((await catalog.read("list_my_reviews", {})).result).toMatchObject({
    assignments: [{ id: requestId, workspaceSlug }],
    nextPage: { workspaceSlug, after: requestId, limit: 20 },
  });
  expect(
    (
      await catalog.read("get_reviewer_assignment", {
        workspaceSlug: "other",
        assignmentId: commandId,
      })
    ).result.status,
  ).toBe("invalid_input");
  expect(ops.reviewer.read).not.toHaveBeenCalled();
});

const reviewerAssignment = (
  id: string,
  status: ToolSuccess<"list_my_reviews">["assignments"][number]["status"],
  evidenceAvailable: boolean,
): ToolSuccess<"list_my_reviews">["assignments"][number] => ({
  id,
  requestId,
  status,
  evidenceAvailable,
  revision: 1,
  reviewer: "Jo",
  hasSubmitted: false,
  email: "jo@example.test",
  applicationTitle: "Meals",
  applicant: "Neighbours",
  organization: "Alder",
  workspaceSlug,
  dueDate: null,
  managerName: "Dana",
  managerEmail: "dana@example.test",
  applicationVersion: 1,
  criteriaVersion: 1,
  basisComparison: {
    applicationVersion: "unknown",
    criteriaVersion: "unknown",
    criteriaContent: "unknown",
  },
  materialChanged: false,
  criteriaChanged: false,
  conflict: "",
  delivery: "sent",
  notification: null,
  expiresAt: "2027-04-01T12:00:00.000Z",
});

it.each([
  { status: "invited", draft: false, assessment: false },
  { status: "accepted", draft: true, assessment: false },
  { status: "submitted", draft: false, assessment: true },
] as const)(
  "cites only the evidence disclosed on a $status reviewer assignment",
  async ({ status, draft, assessment }) => {
    const { ops, catalog } = setup();
    const disclosed = status !== "invited";
    const assignment = {
      ...reviewerAssignment(requestId, disclosed ? "accepted" : "invited", disclosed),
      status,
      hasSubmitted: assessment,
      applicationVersion: 3,
      criteriaVersion: 2,
    };
    const content = assessmentInputSchema.parse({
      applicationVersion: assignment.applicationVersion,
      criteriaVersion: assignment.criteriaVersion,
      date: null,
      position: "Decline",
      amount: null,
      reasoning: "The evidence is incomplete.",
      observations: [],
    });
    const version = content.applicationVersion;
    assert.isNotNull(version);
    const criteria = [{ id: commandId, title: "Need" }];
    vi.mocked(ops.reviewer.read).mockResolvedValue({
      status: "ok",
      value: {
        assignment,
        material: disclosed ? { title: "Meals", version, requested: null, evidence: [] } : null,
        criteria: disclosed ? criteria : null,
        draft: draft ? { revision: 6, content: emptyReviewerDraft() } : null,
        assessment: assessment
          ? {
              id: commandId,
              contactId,
              requestId,
              previousId: null,
              reviewer: "Jo",
              versions: [{ content, criteria, recorder: null, note: "" }],
            }
          : null,
        work: { available: false, reason: "action_unavailable" },
      },
    });

    const receipt = await catalog.read("get_reviewer_assignment", { assignmentId: requestId });

    expect(receipt.result).toMatchObject({ status: "ok", assignment: { id: requestId } });
    expect(receipt.result).not.toHaveProperty(["assignment", "evidenceAvailable"]);
    expect(receipt.citations.filter(({ kind }) => kind !== "observation")).toEqual([
      { kind: "assignment", recordId: requestId, version: "1", label: "Meals" },
      ...(disclosed
        ? [
            { kind: "assigned_material", recordId: requestId, version: "3", label: "Meals" },
            { kind: "assigned_criteria", recordId: requestId, version: "2", label: "Meals" },
          ]
        : []),
      ...(draft
        ? [{ kind: "reviewer_draft", recordId: requestId, version: "6", label: "Meals" }]
        : []),
      ...(assessment
        ? [{ kind: "assessment", recordId: commandId, version: "1", label: "Jo" }]
        : []),
    ]);
  },
);

it("checks every visible assignment in an uncited list using the evidence disclosure of each row", async () => {
  const { ops, catalog } = setup();
  vi.mocked(ops.reviewer.listPage).mockResolvedValue({
    status: "ok",
    value: {
      assignments: [
        reviewerAssignment(requestId, "invited", false),
        reviewerAssignment(commandId, "accepted", true),
      ],
      nextCursor: commandId,
    },
  });
  const observed = await catalog.read("list_my_reviews", { limit: 2 });
  expect(observed.dependencies).toEqual([
    { kind: "reviewer" },
    { kind: "assignment", assignmentId: requestId, evidence: false, active: true },
    { kind: "assignment", assignmentId: commandId, evidence: true, active: true },
  ]);
  expect(observed.result.assignments).toHaveLength(2);
  expect(JSON.stringify(observed.result)).not.toContain("evidenceAvailable");
  vi.mocked(ops.reviewer.assignmentAuthority).mockResolvedValue([
    { id: requestId, status: "invited", evidenceAvailable: false },
    { id: commandId, status: "accepted", evidenceAvailable: false },
  ]);
  expect(await catalog.permits(observed.dependencies)).toBe(false);
  vi.mocked(ops.reviewer.assignmentAuthority).mockResolvedValue([
    { id: commandId, status: "accepted", evidenceAvailable: true },
  ]);
  expect(await catalog.permits(observed.dependencies)).toBe(false);
  vi.mocked(ops.reviewer.assignmentAuthority).mockResolvedValue([
    { id: commandId, status: "accepted", evidenceAvailable: true },
    { id: requestId, status: "invited", evidenceAvailable: false },
  ]);
  expect(await catalog.permits(observed.dependencies)).toBe(true);
  ops.readWorkspace.mockResolvedValue(null);
  expect(await catalog.permits([])).toBe(false);
});

it.each([
  { status: "accepted", evidence: true, active: { active: true } },
  { status: "invited", evidence: false, active: { active: true } },
  { status: "conflict", evidence: false, active: {} },
] as const)(
  "records the evidence and activity of the $status assignment read",
  async ({ status, evidence, active }) => {
    const { ops, catalog } = setup();
    const assignment = reviewerAssignment(commandId, status, evidence);
    const version = aiReviewEntrySchema.shape.applicationVersion.parse(
      assignment.applicationVersion,
    );
    vi.mocked(ops.reviewer.read).mockResolvedValue({
      status: "ok",
      value: {
        assignment,
        material: evidence
          ? { title: assignment.applicationTitle, version, requested: null, evidence: [] }
          : null,
        criteria: null,
        draft: null,
        assessment: null,
        work: evidence ? { available: true } : { available: false, reason: "action_unavailable" },
      },
    });

    const observed = await catalog.read("get_reviewer_assignment", { assignmentId: commandId });

    expect(observed.result.status).toBe("ok");
    expect(observed.dependencies).toEqual([
      { kind: "reviewer" },
      { kind: "assignment", assignmentId: commandId, evidence, ...active },
    ]);
  },
);

it("uses the version supplied by the source for material and assessment citations", async () => {
  const { ops, catalog } = setup();
  vi.mocked(ops.grantmaking.applicationContent).mockResolvedValue({
    status: "ok",
    fingerprint: "f".repeat(32),
    format: "json",
    offset: 0,
    nextOffset: null,
    totalCharacters: 2,
    content: "{}",
  });
  const result = await catalog.read("get_application_content", {
    applicationId,
    section: "material",
    materialVersion: 2,
  });
  expect(result.citations).toEqual([
    { kind: "material", recordId: applicationId, label: "material", version: "2" },
  ]);
  vi.mocked(ops.grantmaking.listReviews).mockResolvedValue({
    status: "ok",
    nextCursor: null,
    reviews: [
      {
        kind: "assessment",
        id: requestId,
        contactId,
        reviewer: "Jo",
        assessmentVersion: 3,
        reviewRevision: reviewRevisionSchema.parse(8),
        applicationVersion: aiReview.applicationVersion,
        criteriaVersion: aiReview.criteriaVersion,
        basisComparison: aiReview.basisComparison,
        freshness: "current",
        recordedApplicationVersion: null,
        recordedCriteriaVersion: null,
      },
    ],
  });
  expect(
    (await catalog.read("list_application_reviews", { applicationId })).citations,
  ).toContainEqual({
    kind: "assessment",
    recordId: requestId,
    label: "Jo",
    version: "3",
  });
});

const roundFingerprint = "f".repeat(32);

it.each([
  [{ section: "criteria", criteriaVersion: 2 }, "2"],
  [{ section: "criteria" }, roundFingerprint],
  [{ section: "preparation_change", revision: 7 }, "7"],
] as const)("cites round content %j at version %s", async (input, version) => {
  const { ops, catalog } = setup();
  vi.mocked(ops.grantmaking.roundContent).mockResolvedValue({
    status: "ok",
    fingerprint: roundFingerprint,
    format: "json",
    offset: 0,
    nextOffset: null,
    totalCharacters: 2,
    content: "{}",
  });

  const receipt = await catalog.read("get_funding_round_content", {
    roundId: applicationId,
    ...input,
  });

  expect(receipt.citations).toEqual([
    { kind: input.section, recordId: applicationId, label: input.section, version },
  ]);
});

const changedAt = "2026-12-01T10:00:00.000Z";
const membership = {
  organizationId: workspace.id,
  active: true,
  administration: "none",
  role: "member",
  email: null,
} as const;

it.each([
  {
    name: "list_application_history",
    input: { applicationId, history: "intake" },
    arrange: ({ grantmaking }: AssistantOperations) => {
      vi.mocked(grantmaking.applicationHistory).mockResolvedValue({
        status: "ok",
        entries: [
          { revision: 1, action: "application.created", recordedAt: changedAt },
          { revision: 2, action: "application.content_changed", recordedAt: changedAt },
        ],
        nextRevision: null,
      });
    },
    citations: [
      { kind: "intake", recordId: applicationId, label: "application.created", version: "1" },
      {
        kind: "intake",
        recordId: applicationId,
        label: "application.content_changed",
        version: "2",
      },
    ],
  },
  {
    name: "list_funding_round_history",
    input: { roundId: applicationId },
    arrange: ({ grantmaking }: AssistantOperations) => {
      vi.mocked(grantmaking.roundHistory).mockResolvedValue({
        status: "ok",
        entries: [
          { revision: 1, action: "round.created", recordedAt: changedAt, budgetChange: null },
          {
            revision: 2,
            action: "round.details_changed",
            recordedAt: changedAt,
            budgetChange: null,
          },
        ],
        nextRevision: null,
      });
    },
    citations: [
      { kind: "round_preparation", recordId: applicationId, label: "round.created", version: "1" },
      {
        kind: "round_preparation",
        recordId: applicationId,
        label: "round.details_changed",
        version: "2",
      },
    ],
  },
  {
    name: "list_team_members",
    input: {},
    arrange: ({ organizations }: AssistantOperations) => {
      vi.mocked(organizations.membersPage).mockResolvedValue({
        status: "ok",
        value: {
          members: [
            { ...membership, membershipId: requestId, userId: "jo", name: "Jo", version: 3 },
            { ...membership, membershipId: commandId, userId: "kai", name: "Kai", version: 4 },
          ],
          nextCursor: null,
        },
      });
    },
    citations: [
      { kind: "member", recordId: requestId, label: "Jo", version: "3" },
      { kind: "member", recordId: commandId, label: "Kai", version: "4" },
    ],
  },
])("cites the source versions returned by $name", async ({ name, input, arrange, citations }) => {
  const { ops, catalog } = setup();
  arrange(ops);

  const receipt = await catalog.read(name, input);

  expect(receipt.citations.filter(({ kind }) => kind !== "observation")).toEqual(citations);
});

const invitationSetup = () => {
  const { ops, catalog } = setup();
  vi.mocked(ops.grantmaking.readApplication).mockImplementation(
    vi.fn().mockResolvedValue({
      status: "ok",
      application: { applicationId, title: "Community garden", intakeRevision: 2 },
    }),
  );
  vi.mocked(ops.applicationRecords.readReviewRequest).mockResolvedValue({
    status: "ok",
    value: {
      id: requestId,
      contactId,
      status: "outstanding",
      reviewer: "Jo",
      fingerprint: "0".repeat(32),
    },
  });
  const contact = {
    contactId,
    name: "Jo",
    email: "jo@example.test",
    affiliation: "",
    archived: false,
    contactRevision: 3,
  };
  vi.mocked(ops.contacts.getContact).mockResolvedValue({ status: "ok", contact });
  const input = { applicationId, requestId, commandId, dueDate: null };
  return { ops, catalog, contact, input };
};

it("simulates an approved demo invitation without invoking delivery", async () => {
  const { ops, catalog, input } = invitationSetup();
  ops.readWorkspace.mockResolvedValue({ ...workspace, kind: "demo" });
  const { preview } = await catalog.preview("invite_reviewer", input);
  assert(preview);
  expect(preview.effects).toEqual([
    "Simulate an invitation email to jo@example.test. No email will be sent.",
  ]);
  expect(await catalog.execute(preview)).toMatchObject({
    kind: "completed",
    result: { delivery: "simulated" },
  });
  expect(ops.managerAssignments.invite).not.toHaveBeenCalled();
});

it("preserves the original delivery ticket when replaying an invitation whose email failed", async () => {
  const { ops, catalog, input } = invitationSetup();
  const { preview } = await catalog.preview("invite_reviewer", input);
  assert(preview);
  const ticket = { assignmentId: commandId, messageId: requestId, kind: "invitation" } as const;
  vi.mocked(ops.managerAssignments.invite).mockResolvedValue({
    status: "ok",
    reviewerDelivery: ticket,
    value: {
      ...reviewerAssignment(commandId, "invited", false),
      endedAt: null,
      delivery: "failed",
    },
  });
  vi.mocked(ops.managerAssignments.forApplication).mockResolvedValue({ status: "ok", value: [] });
  const result = await catalog.execute(preview);
  expect(result).toMatchObject({ kind: "delivering", delivery: ticket });
  expect(result.result).not.toHaveProperty("reviewerDelivery");
  expect(ops.managerAssignments.forApplication).not.toHaveBeenCalled();
});

it.each([
  {
    name: "invite_reviewer",
    retry: "resend",
    fields: { delivery: "failed", notification: "sent" },
    input: { applicationId, requestId, commandId, dueDate: null },
  },
  {
    name: "manage_reviewer_assignment",
    retry: "retry_notification",
    fields: { delivery: "sent", notification: "failed" },
    input: {
      applicationId,
      assignmentId: commandId,
      commandId,
      expectedRevision: 1,
      note: "",
      action: "retry_notification",
    },
  },
] as const)(
  "offers a retry preview when the committed $name email failed to send",
  async ({ name, retry, fields, input }) => {
    const { ops, catalog } = invitationSetup();
    const assignment = { ...reviewerAssignment(commandId, "invited", false), ...fields };
    vi.mocked(ops.managerAssignments.forApplication).mockResolvedValue({
      status: "ok",
      value: [assignment],
    });
    // The committed assignment moves past the approved revision; the retry must target it.
    const saved = { ...assignment, revision: assignment.revision + 1 };

    const commit = async () => {
      vi.mocked(ops.managerAssignments.forApplication).mockResolvedValue({
        status: "ok",
        value: [saved],
      });
      return { status: "ok", value: saved } as const;
    };

    vi.mocked(ops.managerAssignments.invite).mockImplementation(commit);
    vi.mocked(ops.managerAssignments.manage).mockImplementation(commit);
    const { preview } = await catalog.preview(name, input);
    assert(preview);
    const result = await catalog.execute(preview);
    assert(result.kind === "failed");
    expect(result.result.status).toBe("delivery_failed");
    expect(result.retry).toMatchObject({
      name: "manage_reviewer_assignment",
      input: { action: retry, assignmentId: commandId, expectedRevision: saved.revision },
    });
  },
);

it("completes an invitation whose email was sent without offering a retry", async () => {
  const { ops, catalog, input } = invitationSetup();
  vi.mocked(ops.managerAssignments.invite).mockResolvedValue({
    status: "ok",
    value: reviewerAssignment(commandId, "invited", false),
  });
  const { preview } = await catalog.preview("invite_reviewer", input);
  assert(preview);
  const result = await catalog.execute(preview);
  expect(result.kind).toBe("completed");
  expect(result).not.toHaveProperty("retry");
});

it("leaves a failed approved read without a write retry when it disappears from the catalog", async () => {
  const { ops, catalog } = setup();
  expect((await catalog.list()).some((tool) => tool.name === "get_application")).toBe(true);
  ops.readWorkspace.mockResolvedValue({ ...workspace, canWorkOnGrants: false });
  expect((await catalog.list()).some((tool) => tool.name === "get_application")).toBe(false);
  const result = await catalog.execute({
    name: "get_application",
    input: { applicationId },
    effects: [],
    targets: [],
  });
  expect(result.kind).toBe("failed");
  expect(result).not.toHaveProperty("retry", expect.anything());
  expect(ops.grantmaking.readApplication).not.toHaveBeenCalled();
});

it("binds an invitation to its exact recipient and refuses a changed contact", async () => {
  const { ops, catalog, contact, input } = invitationSetup();
  const { preview } = await catalog.preview("invite_reviewer", input);
  assert(preview);
  expect(preview.effects).toEqual(["Send invitation email to jo@example.test."]);
  expect(preview.targets).toContainEqual({
    kind: "contact",
    label: "Jo",
    id: contactId,
    version: "3",
  });
  expect((await catalog.read("invite_reviewer", input)).result.status).toBe("invalid_input");
  vi.mocked(ops.contacts.getContact).mockResolvedValue({
    status: "ok",
    contact: { ...contact, email: "different@example.test", contactRevision: 4 },
  });
  expect((await catalog.execute(preview)).result.status).toBe("stale");
  expect(ops.managerAssignments.invite).not.toHaveBeenCalled();
  const updated = await catalog.preview("invite_reviewer", input);
  assert(updated.preview);
  vi.mocked(ops.managerAssignments.invite).mockResolvedValue({ status: "limited" });
  // PostgreSQL may reorder object keys, but the list of approved targets stays ordered.
  const approved = {
    ...updated.preview,
    input: Object.fromEntries(Object.entries(updated.preview.input).reverse()),
  };
  expect(
    (await catalog.execute({ ...approved, targets: approved.targets.toReversed() })).result.status,
  ).toBe("stale");
  const outcome = await catalog.execute(approved);
  expect(outcome.result.status).toBe("limited");
  expect(ops.managerAssignments.invite).toHaveBeenCalledExactlyOnceWith(actor, {
    publicId: applicationId,
    workspaceSlug,
    requestId,
    commandId,
    dueDate: null,
  });
});

it("returns the new revision for a separate approval before archiving a changed contact", async () => {
  const { catalog, ops } = setup();
  const contact = {
    contactId,
    name: "Jo",
    email: "jo@example.test",
    affiliation: "",
    archived: false,
    contactRevision: 2,
  };
  vi.mocked(ops.contacts.getContact).mockResolvedValue({ status: "ok", contact });
  const original = await catalog.preview("archive_contact", {
    contactId,
    expectedContactRevision: 2,
  });
  assert(original.preview);
  vi.mocked(ops.contacts.getContact).mockResolvedValue({
    status: "ok",
    contact: { ...contact, contactRevision: 3 },
  });
  const stale = await catalog.execute(original.preview);
  expect(stale.result.status).toBe("stale");
  assert(stale.kind === "stale" && stale.retry);
  expect(stale.retry.input.expectedContactRevision).toBe(3);
  expect(ops.contacts.changeContact).not.toHaveBeenCalled();
  vi.mocked(ops.contacts.changeContact).mockResolvedValue({
    status: "ok",
    contact: {
      id: contactId,
      publicId: "k7m2p9x4n6rt",
      organizationId: workspace.id,
      name: contact.name,
      email: contact.email,
      affiliation: "",
      revision: 4,
      archived: true,
    },
  });
  expect((await catalog.execute(stale.retry)).result).toMatchObject({
    status: "ok",
    contact: { archived: true },
  });
  expect(ops.contacts.changeContact).toHaveBeenCalledExactlyOnceWith(actor, {
    action: "archive",
    workspaceSlug,
    contactId,
    expectedContactRevision: 3,
  });
});

it("prevents an unrelated optional selector from relabeling a source citation", async () => {
  const { catalog, ops } = setup();
  vi.mocked(ops.grantmaking.applicationContent).mockResolvedValue({
    status: "ok",
    fingerprint: "a".repeat(32),
    format: "json",
    offset: 0,
    nextOffset: null,
    totalCharacters: 2,
    content: "{}",
  });
  const observed = await catalog.read("get_application_content", {
    applicationId,
    section: "submission",
    materialVersion: 8,
    entryId: requestId,
  });
  expect(observed.citations).toEqual([
    { kind: "submission", label: "submission", recordId: applicationId, version: "a".repeat(32) },
  ]);
});

it("shows the review requests and assignments that an application withdrawal will close", async () => {
  const { catalog, ops } = setup();
  vi.mocked(ops.grantmaking.readApplication).mockImplementation(
    vi.fn().mockResolvedValue({
      status: "ok",
      application: { applicationId, title: "Meals", intakeRevision: 5 },
    }),
  );
  const affected = {
    requests: [{ id: requestId, reviewer: "Jo", revision: 2 }],
    assignments: [{ id: commandId, reviewer: "Jo", revision: 4 }],
  };
  vi.mocked(ops.applicationRecords.readWithdrawalReviews).mockResolvedValue({
    status: "ok",
    value: affected,
  });
  const { preview } = await catalog.preview("withdraw_application", {
    applicationId,
    expectedIntakeRevision: 5,
    withdrawnOn: "2026-10-01",
    reason: "Applicant asked to withdraw",
  });
  assert(preview);
  expect(preview.targets).toEqual([
    { kind: "application", id: applicationId, label: "Meals", version: "5" },
    { kind: "review_request", id: requestId, label: "Jo", version: "2" },
    { kind: "assignment", id: commandId, label: "Jo", version: "4" },
  ]);
  expect(preview.effects).toContain(
    "Close every outstanding review request and end access for its reviewers.",
  );
  // The application intake revision stays at five while a second request is created.
  const addedRequest = { id: contactId, reviewer: "Sam", revision: 3 };
  vi.mocked(ops.applicationRecords.readWithdrawalReviews).mockResolvedValue({
    status: "ok",
    value: { ...affected, requests: [...affected.requests, addedRequest] },
  });
  const execution = await catalog.execute(preview);
  expect(execution.result.status).toBe("stale");
  assert(execution.kind === "stale");
  expect(execution.retry?.targets).toContainEqual({
    kind: "review_request",
    id: addedRequest.id,
    label: "Sam",
    version: "3",
  });
  expect(ops.applications.editApplication).not.toHaveBeenCalled();
});

it("loses an active invitation dependency when the business read still returns a cancelled summary", async () => {
  const { catalog, ops } = setup();
  vi.mocked(ops.reviewer.listPage).mockResolvedValue({
    status: "ok",
    value: { assignments: [reviewerAssignment(commandId, "invited", false)], nextCursor: null },
  });
  const original = await catalog.read("list_my_reviews", {});
  vi.mocked(ops.reviewer.assignmentAuthority).mockResolvedValue([
    { id: commandId, status: "cancelled", evidenceAvailable: false },
  ]);
  expect(await catalog.permits(original.dependencies)).toBe(false);
});

it("gives changed aggregate facts a new evidence reference while preserving the round revision", async () => {
  const cite = async (round: ToolSuccess<"get_funding_round">["round"]) =>
    (
      await describeSuccess({
        name: "get_funding_round",
        access: "grants",
        input: { workspaceSlug, roundId: applicationId },
        success: { status: "ok", round, url: "https://merit.test/round" },
        workspaceSlug,
        project: roundRecord,
      })
    ).citations;

  const money = (minorUnits: string) => ({ minorUnits, currency: "EUR" as const });

  const one = {
    roundId: applicationId,
    preparationRevision: 3,
    title: "Spring",
    applicationCount: 1,
    criteriaVersion: aiReview.criteriaVersion,
    budget: null,
    managerUserId: null,
    managerNeedsReassignment: false,
    totals: {
      requested: money("10"),
      proposed: money("5"),
      remaining: null,
      available: null,
      withdrawnApplications: 0,
      unknownRequests: 0,
      committed: money("0"),
    },
  };
  const two = { ...one, applicationCount: 2, totals: { ...one.totals, requested: money("20") } };
  const { totals, title, ...rest } = two;
  const reordered = { title, totals, ...rest };
  const first = await cite(one);
  const second = await cite(two);
  expect(first.find((item) => item.kind === "round")).toEqual(
    second.find((item) => item.kind === "round"),
  );
  expect(first.find((item) => item.kind === "observation")?.version).toMatch(/^[a-f0-9]{64}$/);
  expect(second.find((item) => item.kind === "observation")?.version).not.toBe(
    first.find((item) => item.kind === "observation")?.version,
  );
  expect(await cite(reordered)).toEqual(second);
});

it("distinguishes a proposed round from the public record id assigned on creation", async () => {
  const { catalog, ops } = setup();
  const prepared = await catalog.preview("create_funding_round", { title: "Spring" });
  assert(prepared.preview);
  const { requestId } = prepared.preview.input;
  expect(prepared.preview.targets).toEqual([
    { kind: "round", requestId, label: "Spring", version: "proposed" },
  ]);
  vi.mocked(ops.rounds.createRound).mockResolvedValue({ status: "ok", publicId: applicationId });
  expect((await catalog.execute(prepared.preview)).result).toEqual({
    status: "ok",
    roundId: applicationId,
  });
  expect(ops.rounds.createRound).toHaveBeenCalledExactlyOnceWith(
    actor,
    expect.objectContaining({ workspaceSlug, requestId, title: "Spring" }),
  );
});

it.each(["invited", "accepted"])(
  "previews cancellation of the linked review request for a %s assignment",
  async (status) => {
    const { catalog, ops } = setup();
    vi.mocked(ops.reviewer.read).mockImplementation(
      vi.fn().mockResolvedValue({
        status: "ok",
        value: {
          assignment: {
            workspaceSlug,
            status,
            requestId,
            applicationTitle: "Gardens",
            revision: 2,
          },
          material: null,
          draft: null,
        },
      }),
    );
    const answer = await catalog.preview("respond_to_review", {
      assignmentId: commandId,
      commandId,
      expectedRevision: 2,
      action: "decline",
      note: "",
    });
    expect(answer.preview?.targets).toContainEqual({
      kind: "review_request",
      id: requestId,
      label: "Gardens",
      version: "assignment revision 2",
    });
    expect(answer.preview?.effects).toContain(
      "Cancel the linked review request and update the application's review revision.",
    );
    expect(ops.reviewer.respond).not.toHaveBeenCalled();
  },
);

it("keeps a refused draft operation from invalidating the reviewer's conversation", async () => {
  const { catalog, ops } = setup();
  vi.mocked(ops.reviewer.read).mockImplementation(
    vi.fn().mockResolvedValue({
      status: "ok",
      value: {
        assignment: { workspaceSlug, status: "invited", requestId, revision: 0 },
        material: null,
        draft: null,
      },
    }),
  );
  const refused = await catalog.preview("submit_reviewer_assessment", {
    assignmentId: commandId,
    commandId,
    expectedDraftRevision: 0,
  });
  expect(refused.result.status).toBe("forbidden");
  vi.mocked(ops.reviewer.assignmentAuthority).mockResolvedValue([
    { id: commandId, status: "invited", evidenceAvailable: false },
  ]);
  expect(await catalog.permits(refused.dependencies)).toBe(true);
  expect(
    (
      await catalog.preview("respond_to_review", {
        assignmentId: commandId,
        commandId,
        expectedRevision: 0,
        action: "accept",
        note: "",
      })
    ).preview,
  ).toBeDefined();
});

const aiReview = aiReviewEntrySchema.parse({
  id: "5a2cb9b7-4a6e-4f5a-a0f2-b0f3a1c0e100",
  applicationVersion: 3,
  criteriaVersion: 1,
  provider: "OpenAI",
  model: "merit-test",
  runBy: { userId: "manager", name: "Dana Reed" },
  provenance: { interface: "web" },
  recordedAt: "2027-01-18T10:00:00.000Z",
  position: "Defer",
  amount: { minorUnits: "0", currency: "EUR" },
  reasoning: "The venue is not confirmed.",
  criteria: [
    {
      criterionId: null,
      title: "Whole application",
      claims: [],
      gaps: ["No dates."],
      strengths: [],
      weaknesses: [],
      concerns: [],
    },
  ],
  questions: [],
  basisComparison: { applicationVersion: "same", criteriaVersion: "same", criteriaContent: "same" },
  freshness: "current",
});

const aiReviewSetup = () => {
  const { ops, catalog } = setup();
  vi.mocked(ops.grantmaking.readApplication).mockImplementation(
    vi.fn().mockResolvedValue({
      status: "ok",
      application: {
        applicationId,
        title: "Community garden",
        intakeRevision: 2,
        applicationVersion: 3,
        criteriaVersion: 1,
      },
    }),
  );
  vi.mocked(ops.reviews.startAiReviewRun).mockResolvedValue({
    status: "ok",
    run: { runId: crypto.randomUUID(), state: "queued" },
  });
  vi.mocked(ops.reviews.readAiReviews).mockResolvedValue({
    status: "ok",
    applicationVersion: 3,
    reviews: [aiReview],
  });
  return { ops, catalog };
};

const aiReviewCitation = {
  kind: "ai_review",
  recordId: aiReview.id,
  version: "3",
  label: "AI review (merit-test)",
};

it("previews an AI review run with its application and criteria versions and its external effect, without running it", async () => {
  const { ops, catalog } = aiReviewSetup();

  expect((await catalog.read("run_ai_review", { applicationId })).result.status).toBe(
    "invalid_input",
  );
  const { preview } = await catalog.preview("run_ai_review", { applicationId });

  assert(preview);
  expect(preview.targets).toEqual([
    {
      kind: "application",
      id: applicationId,
      label: "Community garden",
      version: "application version 3, criteria version 1",
    },
  ]);
  expect(preview.effects).toEqual([
    "Sends this application's entered fields and the round's criteria to OpenAI (merit-test). Attached PDFs and their filenames stay in Merit.",
    "Saves a new AI review.",
  ]);
  // The material a person approves is bound to the run, so a run that finds other versions refuses.
  expect(preview.input).toMatchObject({
    expectedApplicationVersion: 3,
    expectedCriteriaVersion: 1,
  });
  expect(ops.reviews.startAiReviewRun).not.toHaveBeenCalled();
});

it.each([
  {
    name: "create_contact",
    idField: "contactId",
    copiedId: contactId,
    input: { details: { name: "New Person", email: "new@example.test", affiliation: "" } },
  },
  {
    name: "create_funding_round",
    idField: "requestId",
    copiedId: requestId,
    input: { title: "Autumn" },
  },
  {
    name: "create_application",
    idField: "requestId",
    copiedId: requestId,
    input: { roundId: applicationId, title: "Second proposal" },
  },
])(
  "binds a server-generated identity to $name through refresh and retry",
  async ({ name, idField, copiedId, input }) => {
    const { catalog, ops } = setup();
    vi.mocked(ops.grantmaking.readRound, { deep: true, partial: true }).mockResolvedValue({
      status: "ok",
      round: { roundId: applicationId, title: "Community grants", preparationRevision: 1 },
    });

    const listed = (await catalog.list()).find((tool) => tool.name === name);
    assert(listed);
    expect(listed.inputSchema.properties).not.toHaveProperty(idField);
    expect(listed.inputSchema.required ?? []).not.toContain(idField);
    expect(listed.description).not.toContain(idField);

    const { preview } = await catalog.preview(name, { ...input, [idField]: copiedId });
    assert(preview);
    const id = preview.input[idField];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(id).not.toBe(copiedId);
    expect(preview.targets).toContainEqual(
      expect.objectContaining(idField === "contactId" ? { id } : { requestId: id }),
    );

    const next = await catalog.preview(name, input);
    expect(next.preview?.input[idField]).toMatch(/^[0-9a-f-]{36}$/);
    expect(next.preview?.input[idField]).not.toBe(id);
    expect((await catalog.preview(name, preview.input, "refresh")).preview).toEqual(preview);
    expect((await catalog.preview(name, preview.input, "retry")).preview).toEqual(preview);
  },
);

it("generates a run identity for a new AI review and preserves it when refreshing approval", async () => {
  const { catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);
  const runId = preview.input.runId;

  expect(runId).toMatch(/^[0-9a-f-]{36}$/);
  const listed = (await catalog.list()).find((tool) => tool.name === "run_ai_review");
  expect(listed?.description).toContain("approves the preview");
  expect(listed?.description).not.toMatch(/runId|get_ai_review_run/);
  expect(listed?.inputSchema.properties).toHaveProperty("applicationId");
  expect(listed?.inputSchema.properties).not.toHaveProperty("runId");
  expect(
    (await catalog.preview("run_ai_review", preview.input, "refresh")).preview?.input.runId,
  ).toBe(runId);
  const retry = await catalog.preview("run_ai_review", preview.input, "retry");
  expect(retry.preview?.input.runId).toBeDefined();
  expect(retry.preview?.input.runId).not.toBe(runId);
  // A run ID the model supplies, for instance copied from an earlier action, is replaced.
  const supplied = (await catalog.preview("run_ai_review", { applicationId, runId })).preview;
  expect(supplied?.input.runId).toMatch(/^[0-9a-f-]{36}$/);
  expect(supplied?.input.runId).not.toBe(runId);
});

it("executes an approved AI review run with its identity and the versions it showed, and cites the saved review as an AI review", async () => {
  const { ops, catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);

  const executed = await catalog.execute(preview);

  expect(ops.reviews.startAiReviewRun).toHaveBeenCalledExactlyOnceWith(actor, {
    workspaceSlug,
    publicId: applicationId,
    runId: preview.input.runId,
    expectedApplicationVersion: 3,
    expectedCriteriaVersion: 1,
  });
  expect(executed.result).toMatchObject({ status: "ok", run: { state: "queued" } });
  expect(executed.citations).not.toContainEqual(aiReviewCitation);
});

it.each([
  ["the application", { applicationVersion: 4, criteriaVersion: 1 }],
  ["the criteria", { applicationVersion: 3, criteriaVersion: 2 }],
])("reports an approved AI review run stale when %s changed before it ran", async (_name, now) => {
  const { ops, catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);
  vi.mocked(ops.grantmaking.readApplication).mockResolvedValue({
    status: "ok",
    application: {
      applicationId,
      title: "Community garden",
      intakeRevision: 2,
      ...now,
    },
  } as Awaited<ReturnType<typeof ops.grantmaking.readApplication>>);

  const executed = await catalog.execute(preview);

  expect(executed.result.status).toBe("stale");
  assert(executed.kind === "stale");
  expect(executed.retry?.targets[0]?.version).toBe(
    `application version ${now.applicationVersion}, criteria version ${now.criteriaVersion}`,
  );
  expect(ops.reviews.startAiReviewRun).not.toHaveBeenCalled();
});

it("reports an approved AI review run stale when the run itself finds the versions moved on", async () => {
  const { ops, catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);
  vi.mocked(ops.reviews.startAiReviewRun).mockResolvedValue({ status: "conflict" });

  expect((await catalog.execute(preview)).result.status).toBe("stale");
});

it("cites each saved AI review and the current state observed when reading reviews", async () => {
  const { catalog, ops } = aiReviewSetup();

  const read = () => catalog.read("read_ai_reviews", { applicationId });

  const first = await read();
  const observation = first.citations.find((item) => item.kind === "observation");
  assert(observation);
  expect(observation.recordId).toBe(applicationId);
  expect(first.citations).toEqual([observation, aiReviewCitation]);

  vi.mocked(ops.reviews.readAiReviews).mockResolvedValueOnce({
    status: "ok",
    applicationVersion: 3,
    reviews: [{ ...aiReview, freshness: "outdated" }],
  });
  const [changed, ...records] = (await read()).citations;
  expect(records).toEqual([aiReviewCitation]);
  expect(changed).toEqual({ ...observation, version: changed?.version });
  expect(changed?.version).not.toBe(observation.version);

  vi.mocked(ops.reviews.readAiReviews).mockResolvedValueOnce({
    status: "ok",
    applicationVersion: 4,
    reviews: [],
  });
  expect((await read()).citations).toEqual([
    expect.objectContaining({ kind: "observation", recordId: applicationId }),
  ]);
});

it("finds the review an approved AI review run already saved without running it again", async () => {
  const { ops, catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);
  vi.mocked(ops.reviews.getAiReviewRun).mockResolvedValueOnce({
    status: "ok",
    run: { runId: String(preview.input.runId), state: "saved", review: aiReview },
  });

  const recovered = await catalog.readReviewOutcome(preview);

  expect(ops.reviews.getAiReviewRun).toHaveBeenCalledExactlyOnceWith(actor, {
    workspaceSlug,
    publicId: applicationId,
    runId: preview.input.runId,
  });
  expect(recovered?.result).toMatchObject({ status: "ok", applicationId });
  expect(recovered?.citations).toContainEqual(aiReviewCitation);
  expect(ops.reviews.startAiReviewRun).not.toHaveBeenCalled();
  expect(ops.reviews.cancelAiReviewRun).not.toHaveBeenCalled();
  expect(await catalog.readReviewOutcome({ ...preview, name: "request_review" })).toBeUndefined();
  expect(await catalog.readReviewOutcome({ ...preview, input: { applicationId } })).toBeUndefined();
});

it("cancels the exact approved AI review run and returns its outcome", async () => {
  const { ops, catalog } = aiReviewSetup();
  const { preview } = await catalog.preview("run_ai_review", { applicationId });
  assert(preview);
  vi.mocked(ops.reviews.cancelAiReviewRun).mockResolvedValueOnce({
    status: "ok",
    run: { runId: String(preview.input.runId), state: "cancelled" },
  });

  expect(await catalog.cancelReviewOutcome(preview)).toMatchObject({
    kind: "stopped",
    result: { status: "cancelled" },
  });
  expect(ops.reviews.cancelAiReviewRun).toHaveBeenCalledExactlyOnceWith(actor, {
    workspaceSlug,
    publicId: applicationId,
    runId: preview.input.runId,
  });
  expect(ops.reviews.getAiReviewRun).not.toHaveBeenCalled();
});

it.for([
  ["readReviewOutcome", "getAiReviewRun"],
  ["cancelReviewOutcome", "cancelAiReviewRun"],
] as const)(
  "reports a missing review as stopped in %s only while grants access remains",
  async ([outcome, operation]) => {
    const { ops, catalog } = aiReviewSetup();
    const { preview } = await catalog.preview("run_ai_review", { applicationId });
    assert(preview);
    const lookup = vi.mocked(ops.reviews[operation]);
    lookup.mockResolvedValueOnce({ status: "not_found" });

    expect(await catalog[outcome](preview)).toMatchObject({
      kind: "stopped",
      result: { status: "cancelled" },
    });

    lookup.mockImplementationOnce(async () => {
      ops.readWorkspace.mockResolvedValue({ ...workspace, canWorkOnGrants: false });
      return { status: "not_found" };
    });
    expect(await catalog[outcome](preview)).toBeUndefined();
  },
);

it("refuses an AI review run when the provider is not configured", async () => {
  const { ops, catalog } = aiReviewSetup();
  ops.reviews.aiReviewProvider = null;

  expect((await catalog.preview("run_ai_review", { applicationId })).result.status).toBe(
    "provider_unconfigured",
  );
});

it("withholds both AI review tools from a reviewer and refuses them without calling a service", async () => {
  const { ops, catalog } = setup();
  ops.readWorkspace.mockResolvedValue({
    ...workspace,
    role: "reviewer",
    canWorkOnGrants: false,
    canViewTeam: false,
  });
  const names = (await catalog.list()).map((tool) => tool.name);
  expect(names).not.toContain("run_ai_review");
  expect(names).not.toContain("read_ai_reviews");
  expect((await catalog.read("read_ai_reviews", { applicationId })).result.status).toBe(
    "forbidden",
  );
  expect((await catalog.preview("run_ai_review", { applicationId })).result.status).toBe(
    "forbidden",
  );
  expect(ops.reviews.readAiReviews).not.toHaveBeenCalled();
  expect(ops.reviews.startAiReviewRun).not.toHaveBeenCalled();
});
