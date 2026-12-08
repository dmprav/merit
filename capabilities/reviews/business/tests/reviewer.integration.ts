import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { assert, expect } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { lockApplicationCase } from "@merit/applications/locks";
import { withAuditFailure, recordedEvents } from "@merit/audit/testing";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { noContactGrantWork } from "@merit/contacts/testing";
import { withDatabase } from "@merit/db";
import { actor } from "@merit/organizations/testing/workspace";
import {
  assignmentScope,
  readWorkspace,
  writeScoped,
  writeWorkspace,
} from "@merit/organizations/transactions";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import {
  createReviewerService,
  createReviewerMessageActivities,
  reconcileReviewerMessages,
  saveApplicationReview,
  type ReviewerMessageWork,
} from "@merit/reviews/server";
import { isCurrentAssessment } from "@merit/reviews/server/integrations";
import { createInlineReviewerService } from "@merit/reviews/testing";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { readCaseReviews } from "../src/server/persistence/commands/reviews";
import { reviewStatuses } from "../src/server/persistence/overview";
import { listPendingReviewerMessages } from "../src/server/persistence/reviewer-records";
import { readReviewSummaryPage } from "../src/server/persistence/summary-entries";
import { assessmentContent } from "./assessment-test";
import { reviewerTest, sam } from "./reviewer-test";

const it = reviewerTest.extend("restricted", async ({ runtimeUrl, reviewerScenario }) =>
  createInlineReviewerService({
    database: (operation) => withDatabase(runtimeUrl, operation),
    send: async (message) => {
      reviewerScenario.messages.push(message);
    },
    reviewerUrl: () => "https://merit.test/review",
    managerUrl: () => "https://merit.test/manage",
  }),
);

it("pages past another reviewer's assignment without losing the next visible assignment", async ({
  db,
  database,
  applications,
  reviewerScenario: s,
  restricted,
}) => {
  // A program manager can see colleagues’ assignments in the workspace, but My work is personal.
  const other = { userId: "other" };
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('alder', 'other', 'other@example.test', 'program_manager')",
  );
  const contact = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug: "alder",
      action: "create",
      contactId: randomUUID(),
      details: { name: "Other Reviewer", email: "other@example.test", affiliation: "" },
    },
    noContactGrantWork,
  );
  assert(contact.status === "ok");
  const first = "00000000-0000-4000-8000-000000000001";
  const hidden = "00000000-0000-4000-8000-000000000002";
  const last = "00000000-0000-4000-8000-000000000003";
  for (const [commandId, contactId] of [
    [first, contact.contact.id],
    [hidden, s.contactId],
    [last, contact.contact.id],
  ] as const) {
    // Let each recipient receive another invitation outside the delivery cooldown.
    await database.client.query(
      "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE kind = 'invitation'",
    );
    const address = await applications.createApplication(`Review ${commandId}`);
    const requestId = await s.requestReview(address, contactId);
    expect(
      await s.service.invite(actor, { ...address, requestId, commandId, dueDate: null }),
    ).toMatchObject({
      status: "ok",
      value: { id: commandId },
    });
  }

  const input = { workspaceSlug: "alder", limit: 1 };
  const page = await restricted.listPage(other, input);
  assert(page.status === "ok" && page.value.nextCursor);
  expect(page.value).toMatchObject({ assignments: [{ id: first }], nextCursor: first });
  expect(
    await restricted.listPage(other, { ...input, after: page.value.nextCursor }),
  ).toMatchObject({
    status: "ok",
    value: { assignments: [{ id: last }], nextCursor: null },
  });
  const unscoped = await restricted.listPage(other, { limit: 2 });
  expect(unscoped).toMatchObject({
    status: "ok",
    value: { assignments: [{ id: first }, { id: last }], nextCursor: null },
  });
});

it("limits manager assignment pages to the requested application and cursor", async ({
  applications,
  reviewerScenario: s,
  restricted,
}) => {
  const unrelated = await applications.createApplication("Without reviewers");
  expect(await restricted.forApplicationPage(actor, { ...unrelated, limit: 1 })).toEqual({
    status: "ok",
    value: { assignments: [], nextCursor: null },
  });
  expect(await restricted.forApplicationPage(actor, { ...s.address, limit: 1 })).toMatchObject({
    status: "ok",
    value: { assignments: [{ id: s.assignmentId }], nextCursor: null },
  });
  expect(
    await restricted.forApplicationPage(actor, { ...s.address, limit: 1, after: s.assignmentId }),
  ).toEqual({
    status: "ok",
    value: { assignments: [], nextCursor: null },
  });
});

it("withholds the manager assignment list from a reviewer on the application", async ({
  reviewerScenario: s,
  restricted,
}) => {
  expect(await restricted.forApplicationPage(sam, { ...s.address, limit: 1 })).toEqual({
    status: "ok",
    value: { assignments: [], nextCursor: null },
  });
});

it("links a restricted reviewer submission to the prior assessment in case order", async ({
  database,
  db,
  reviewerScenario: s,
  restricted,
}) => {
  const prior = randomUUID();
  expect(
    await saveApplicationReview(db, actor, {
      ...s.address,
      expectedRevision: reviewRevisionSchema.parse(1),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: {
        action: "record",
        id: prior,
        contactId: s.contactId,
        previousId: null,
        requestId: null,
        content: assessmentContent(),
      },
    }),
  ).toMatchObject({ status: "ok" });
  await s.respond("accept");
  await s.save();
  expect(await s.submit(restricted)).toMatchObject({ status: "ok" });
  expect(
    (
      await database.client.query("SELECT previous_id, position FROM assessments WHERE id = $1", [
        s.assignmentId,
      ])
    ).rows,
  ).toEqual([{ previous_id: prior, position: 1 }]);
});

it.for(["resend", "retry_notification"] as const)(
  "delivers and recovers a %s by another current program manager",
  async (action, { database, db, restricted, reviewerScenario: s }) => {
    await database.client.query(
      "INSERT INTO memberships (organization_id, user_id, role) VALUES ('alder', 'other', 'program_manager')",
    );
    await database.client.query(
      "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE id = $1",
      [s.invitation.commandId],
    );
    const submission = action === "retry_notification";
    if (submission) {
      await s.respond("accept");
      await s.save();
      s.setDeliveryFailure(true);
      await s.submit();
    } else {
      await database.client.query(
        "DELETE FROM memberships WHERE organization_id = 'alder' AND user_id = $1",
        [actor.userId],
      );
    }
    const { revision } = (await s.read()).assignment;
    const result = await restricted.manage(
      { userId: "other" },
      {
        ...s.address,
        assignmentId: s.assignmentId,
        commandId: randomUUID(),
        expectedRevision: revision,
        action,
        note: "",
      },
    );
    expect(result).toMatchObject({
      status: "ok",
      value: submission ? { notification: "sent" } : { delivery: "sent" },
    });
    const kind = submission ? "submission" : "invitation";
    const message = s.messages.at(-1)!;
    expect(message.kind).toBe(kind);
    if (submission) {
      expect(message.to).toBe(s.messages.find(({ kind }) => kind === "invitation")?.managerEmail);
    }
    await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
      message.id,
    ]);
    expect(await listPendingReviewerMessages(db, 100)).toEqual([
      { kind, assignmentId: s.assignmentId, messageId: message.id, userId: "other" },
    ]);
  },
);

it("reclaims a pending notification whose retrying manager lost authority", async ({
  database,
  runtimeUrl,
  restricted,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  s.setDeliveryFailure(true);
  await s.submit();

  const notice = async () =>
    (
      await database.client.query<{ id: string; delivery_token: string; status: string }>(
        "SELECT id, delivery_token, status FROM reviewer_messages WHERE assignment_id=$1 AND kind='submission'",
        [s.assignmentId],
      )
    ).rows[0]!;

  const failed = await notice();
  expect(failed.status).toBe("failed");
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, role) VALUES ('alder','other','program_manager')",
  );
  const paused = createReviewerService({
    database: (operation) => withDatabase(runtimeUrl, operation),
    start: async () => false,
  });
  const retry = {
    ...s.address,
    assignmentId: s.assignmentId,
    commandId: randomUUID(),
    expectedRevision: (await s.read()).assignment.revision,
    action: "retry_notification" as const,
    note: "",
  };
  expect(await paused.manage({ userId: "other" }, retry)).toMatchObject({
    status: "ok",
    value: { notification: "pending" },
  });
  const pending = await notice();
  await paused.manage(actor, { ...retry, commandId: randomUUID() });
  expect(await notice()).toEqual(pending);
  await database.client.query(
    "UPDATE memberships SET role='member' WHERE organization_id='alder' AND user_id='other'",
  );
  expect(await restricted.manage(actor, { ...retry, commandId: randomUUID() })).toMatchObject({
    status: "ok",
    value: { notification: "sent" },
  });
  const sent = await notice();
  expect(sent.id).toBe(failed.id);
  expect(sent.delivery_token).not.toBe(pending.delivery_token);
});

it("leaves a reclaimed pending notice pending when the original attempt fails", async ({
  db,
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  s.setDeliveryFailure(true);
  await s.submit();

  const notice = async () =>
    (
      await database.client.query<{ id: string; delivery_token: string; status: string }>(
        "SELECT id, delivery_token, status FROM reviewer_messages WHERE assignment_id=$1 AND kind='submission'",
        [s.assignmentId],
      )
    ).rows[0]!;

  const failed = await notice();
  expect(failed.status).toBe("failed");
  await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
    failed.id,
  ]);
  const activities = createReviewerMessageActivities({
    database: async (operation) => operation(db),
    send: async () => {
      throw new Error("Sender unavailable");
    },
    reviewerUrl: () => "https://merit.test/review",
    managerUrl: () => "https://merit.test/manage",
  });
  const work = {
    userId: actor.userId,
    assignmentId: s.assignmentId,
    kind: "submission" as const,
    messageId: failed.id,
  };
  const deliveryToken = await activities.reviewerDeliveryToken(work);
  assert(deliveryToken);
  expect(deliveryToken).toBe(failed.delivery_token);
  await database.client.query(
    "UPDATE reviewer_messages SET delivery_token = gen_random_uuid() WHERE id = $1",
    [failed.id],
  );
  expect(await activities.failReviewerMessage({ ...work, deliveryToken })).toBe("stopped");
  const reclaimed = await notice();
  expect(reclaimed.status).toBe("pending");
  expect(reclaimed.delivery_token).not.toBe(failed.delivery_token);
  expect(
    await activities.failReviewerMessage({ ...work, deliveryToken: reclaimed.delivery_token }),
  ).toBe("failed");
  expect((await notice()).status).toBe("failed");
  await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
    failed.id,
  ]);
  expect(await activities.failReviewerMessage(work)).toBe("failed");
  expect((await notice()).delivery_token).toBe(reclaimed.delivery_token);
});

it("refuses new invitations without a qualifying workspace membership and sends no email", async ({
  db,
  database,
  applications,
  reviewerScenario: s,
}) => {
  const address = await applications.createApplication("Membership prerequisite");
  const contact = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug: "alder",
      action: "create",
      contactId: randomUUID(),
      details: { name: "Other Reviewer", email: "other@example.test", affiliation: "" },
    },
    noContactGrantWork,
  );
  assert(contact.status === "ok");
  const requestId = randomUUID();
  expect(
    await saveApplicationReview(db, actor, {
      ...address,
      expectedRevision: reviewRevisionSchema.parse(0),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: { action: "request", id: requestId, contactId: contact.contact.id, replacesId: null },
    }),
  ).toMatchObject({ status: "ok" });

  for (const membership of ["absent", "member", "disabled"]) {
    if (membership === "member") {
      await database.client.query(
        "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('alder', 'other', 'other@example.test', 'member')",
      );
    }
    if (membership === "disabled") {
      await database.client.query(
        "UPDATE memberships SET role = 'reviewer' WHERE organization_id = 'alder' AND user_id = 'other'",
      );
      await database.client.query("UPDATE app_users SET active = false WHERE id = 'other'");
    }
    const commandId = randomUUID();
    expect(
      await s.service.invite(actor, { ...address, requestId, commandId, dueDate: null }),
    ).toEqual({ status: "invalid", error: "workspace_membership_required" });
    expect(
      (
        await database.client.query("SELECT id FROM review_assignments WHERE request_id = $1", [
          requestId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await database.client.query("SELECT id FROM reviewer_messages WHERE assignment_id = $1", [
          commandId,
        ])
      ).rows,
    ).toEqual([]);
    expect(s.messages).toHaveLength(1);
  }
});

it("replays an invitation without sending a second message", async ({ reviewerScenario: s }) => {
  expect(s.messages).toHaveLength(1);
  expect(s.messages[0]).toMatchObject({
    kind: "invitation",
    to: "sam@example.test",
    url: `https://merit.test/app/alder/work/${s.assignmentId}`,
  });
  expect(await s.service.invite(actor, s.invitation)).toMatchObject({
    status: "ok",
    value: { id: s.assignmentId },
  });
  expect(s.messages).toHaveLength(1);
});

it("rejects a manager command that reuses the invitation command ID", async ({
  reviewerScenario: s,
  restricted,
}) => {
  const cancellation = {
    ...s.address,
    assignmentId: s.assignmentId,
    commandId: s.invitation.commandId,
    expectedRevision: 0,
    action: "cancel",
    note: "",
  } as const;
  expect(await restricted.manage(actor, cancellation)).toEqual({ status: "conflict" });
  expect((await s.read()).assignment).toMatchObject({ status: "invited", revision: 0 });

  const newCommand = { ...cancellation, commandId: randomUUID() };
  expect(await restricted.manage(actor, newCommand)).toMatchObject({
    status: "ok",
    value: { status: "cancelled", revision: 1 },
  });
  expect(await restricted.manage(actor, newCommand)).toMatchObject({
    status: "ok",
    value: { status: "cancelled", revision: 1 },
  });
});

it("rejects a response that reuses a different response command ID", async ({
  reviewerScenario: s,
  restricted,
}) => {
  const acceptance = {
    assignmentId: s.assignmentId,
    commandId: randomUUID(),
    expectedRevision: 0,
    action: "accept",
    note: "",
  } as const;
  expect(await restricted.respond(sam, acceptance)).toMatchObject({ status: "ok" });
  expect(await restricted.respond(sam, acceptance)).toMatchObject({ status: "ok" });

  const withdrawal = { ...acceptance, action: "decline", expectedRevision: 1 } as const;
  expect(await restricted.respond({ userId: "other" }, withdrawal)).toEqual({
    status: "not_found",
  });
  expect(await restricted.respond(sam, withdrawal)).toEqual({ status: "conflict" });
  expect((await s.read()).assignment).toMatchObject({ status: "accepted", revision: 1 });
});

it("withholds evidence and draft access until the reviewer accepts", async ({
  reviewerScenario: s,
}) => {
  expect(await s.read()).toMatchObject({
    material: null,
    draft: null,
    assessment: null,
    work: { available: false, reason: "action_unavailable" },
  });
});

it("replays a draft save at its original revision", async ({ reviewerScenario: s }) => {
  await s.respond("accept");
  const { draft } = await s.read();
  assert(draft);
  const input = {
    assignmentId: s.assignmentId,
    commandId: randomUUID(),
    expectedDraftRevision: draft.revision,
    draft: { ...draft.content, reasoning: "Independent evidence" },
  };
  expect(await s.service.saveDraft(sam, input)).toEqual({ status: "ok", value: { revision: 1 } });
  expect(await s.service.saveDraft(sam, input)).toEqual({ status: "ok", value: { revision: 1 } });
  expect((await s.read()).draft).toMatchObject({ revision: 1, content: input.draft });
});

it("preserves the current draft when a stale device tries to overwrite it", async ({
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  const { draft } = await s.read();
  assert(draft);
  expect(await s.save("Current reasoning")).toMatchObject({ status: "ok" });
  expect(
    await s.service.saveDraft(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: draft.revision,
      draft: { ...draft.content, reasoning: "Stale edit" },
    }),
  ).toEqual({ status: "conflict" });
  expect((await s.read()).draft?.content.reasoning).toBe("Current reasoning");
});

it("keeps private reviewer writing out of manager assignment reads", async ({
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  const reasoning = "Private draft visible only to the reviewer";
  expect(await s.save(reasoning)).toMatchObject({ status: "ok" });
  expect(await s.service.read(actor, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  const assignments = await s.service.forApplication(actor, s.address);
  expect(assignments).toMatchObject({ status: "ok", value: [{ id: s.assignmentId }] });
  expect(JSON.stringify(assignments)).not.toContain(reasoning);
});

it("replays a submission without another event or notification", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  expect(await s.save()).toMatchObject({ status: "ok" });
  const submission = {
    assignmentId: s.assignmentId,
    commandId: "AA90F6BE-8026-4489-8EB5-5C05610807DA",
    expectedDraftRevision: 1,
  };
  expect(await s.service.submit(sam, submission)).toEqual({ status: "ok", value: { revision: 2 } });
  expect(await s.service.submit(sam, submission)).toEqual({ status: "ok", value: { revision: 2 } });

  expect(await recordedEvents(database.client, "target_type = 'assessment'")).toEqual([
    `assessment.submitted assessment/${s.assignmentId}@1`,
  ]);
  expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(1);
});

it("rejects a submission that reuses the acceptance command ID", async ({
  database,
  reviewerScenario: s,
  restricted,
}) => {
  const commandId = randomUUID();
  expect(
    await restricted.respond(sam, {
      assignmentId: s.assignmentId,
      commandId,
      expectedRevision: 0,
      action: "accept",
      note: "",
    }),
  ).toMatchObject({ status: "ok" });
  expect(await s.save()).toMatchObject({ status: "ok" });

  const submission = { assignmentId: s.assignmentId, commandId, expectedDraftRevision: 1 };
  expect(await restricted.submit(sam, submission)).toEqual({ status: "conflict" });
  expect((await s.read()).assessment).toBeNull();
  expect(await recordedEvents(database.client, "target_type = 'assessment'")).toEqual([]);
  expect(s.messages).toHaveLength(1);
});

it("attributes a submitted assessment to the reviewer", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect(
    (
      await database.client.query(
        "SELECT * FROM audit_events WHERE action = 'assessment.submitted'",
      )
    ).rows,
  ).toMatchObject([
    {
      action: "assessment.submitted",
      organization_id: "alder",
      actor_user_id: "sam",
      actor_name: "Sam Morgan",
      provenance: { interface: "web" },
      target_type: "assessment",
      target_id: s.assignmentId,
      target_revision: 1,
    },
  ]);
});

it("requires an explanation for an amendment and records the new assessment version", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await s.submit();

  const submitted = () =>
    recordedEvents(database.client, "action IN ('assessment.submitted', 'assessment.amended')");

  expect(await s.save("Amended independent reasoning")).toMatchObject({ status: "ok" });
  expect(await s.submit()).toEqual({ status: "invalid", error: "submission_incomplete" });
  expect(await submitted()).toHaveLength(1);
  expect(await s.save("Amended independent reasoning", "Corrected interpretation")).toMatchObject({
    status: "ok",
  });
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect(await submitted()).toEqual(
    [
      `assessment.submitted assessment/${s.assignmentId}@1`,
      `assessment.amended assessment/${s.assignmentId}@2`,
    ].sort(),
  );
  expect((await s.read()).assessment?.versions).toHaveLength(2);
  expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(1);
});

it("refuses a manager follow-up and keeps the reviewer's amendment current", async ({
  database,
  runtimeUrl,
  restricted,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit(restricted)).toMatchObject({ status: "ok" });

  await withDatabase(runtimeUrl, async (db) => {
    const readReviews = () =>
      readWorkspace(db, actor.userId, s.address.workspaceSlug, (tx) =>
        readCaseReviews(tx, s.address.publicId),
      );

    const readEvents = () => recordedEvents(database.client, "target_type = 'assessment'");

    const initial = await readReviews();
    const events = await readEvents();
    const content = assessmentContent();
    const baseline = {
      ...s.address,
      expectedApplicationVersion: content.applicationVersion,
      expectedCriteriaVersion: content.criteriaVersion,
    };
    const followUpId = randomUUID();
    expect(
      await saveApplicationReview(db, actor, {
        ...baseline,
        expectedRevision: initial.revision,
        change: {
          action: "record",
          id: followUpId,
          contactId: s.contactId,
          previousId: s.assignmentId,
          requestId: null,
          content,
        },
      }),
    ).toEqual({ status: "invalid", error: "reviewer_authored" });
    expect(await readReviews()).toEqual(initial);
    expect(await readEvents()).toEqual(events);

    const reasoning = "Amended independent reasoning";
    expect(await s.save(reasoning, "Corrected interpretation")).toMatchObject({ status: "ok" });
    expect(await s.submit(restricted)).toMatchObject({ status: "ok" });
    const amended = await readReviews();
    expect(amended.assessments).toHaveLength(1);
    expect(amended.assessments[0]?.versions.at(-1)?.content.reasoning).toBe(reasoning);

    await writeWorkspace(db, actor.userId, s.address.workspaceSlug, async (tx) => {
      const locked = await lockApplicationCase(tx, actor.userId, s.address);
      assert(locked);
      const { caseId, roundId } = locked;
      const summary = await readReviewSummaryPage(
        tx,
        {
          caseId,
          roundId,
          applicationVersion: content.applicationVersion,
          criteriaVersion: content.criteriaVersion,
          reviewRevision: amended.revision,
        },
        { limit: 10 },
      );
      expect(summary).toHaveLength(1);
      expect(summary[0]).toMatchObject({
        id: s.assignmentId,
        kind: "assessment",
        assessmentVersion: 2,
      });
      const statuses = reviewStatuses(
        sql`${caseId}`,
        sql`${content.applicationVersion}`,
        sql`${roundId}`,
        sql`${content.criteriaVersion}`,
      );
      expect(
        (await tx.execute(sql`select id, assessment_version, status from ${statuses}`)).rows,
      ).toEqual([{ id: s.assignmentId, assessment_version: 2, status: "current" }]);
      expect(await isCurrentAssessment(locked, { id: s.assignmentId, version: 2 })).toBe(true);
      expect(await isCurrentAssessment(locked, { id: s.assignmentId, version: 1 })).toBe(false);
    });

    const requestId = randomUUID();
    expect(
      await saveApplicationReview(db, actor, {
        ...baseline,
        expectedRevision: amended.revision,
        change: { action: "request", id: requestId, contactId: s.contactId, replacesId: null },
      }),
    ).toMatchObject({ status: "ok" });
    expect((await readReviews()).requests).toContainEqual(
      expect.objectContaining({ id: requestId, status: "outstanding" }),
    );
  });
});

it("rejects a draft amount with more than two decimal places and leaves the draft unchanged", async ({
  reviewerScenario: s,
}) => {
  expect(await s.respond("accept")).toMatchObject({ status: "ok", value: { status: "accepted" } });
  const page = await s.read();
  assert(page.draft);

  expect(
    await s.service.saveDraft(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: page.draft.revision,
      draft: { ...page.draft.content, position: "Fund", amount: "40.005", reasoning: "Evidence" },
    }),
  ).toEqual({ status: "invalid", error: "invalid_input" });
  expect((await s.read()).draft).toEqual(page.draft);
});

it("rolls back a reviewer's submission when its audit event cannot be recorded", async ({
  database,
  reviewerScenario: s,
}) => {
  expect(await s.respond("accept")).toMatchObject({ status: "ok" });
  expect(await s.save()).toMatchObject({ status: "ok" });
  await expect(withAuditFailure(database.client, () => s.submit())).rejects.toMatchObject({
    cause: { message: "Audit recording failed" },
  });
  expect(await s.read()).toMatchObject({ assignment: { status: "accepted" }, assessment: null });
  expect((await database.client.query("SELECT id FROM assessments")).rows).toEqual([]);
  expect(await recordedEvents(database.client, "target_type = 'assessment'")).toEqual([]);
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect(await recordedEvents(database.client, "target_type = 'assessment'")).toHaveLength(1);
});

it("records a submission under the name the assessment carries when the profile has none", async ({
  database,
  reviewerScenario: s,
}) => {
  await database.client.query("UPDATE app_users SET name = NULL WHERE id = 'sam'");
  expect(await s.respond("accept")).toMatchObject({ status: "ok" });
  expect(await s.save()).toMatchObject({ status: "ok" });
  expect(await s.submit()).toMatchObject({ status: "ok" });

  expect(
    (
      await database.client.query(
        "SELECT actor_name FROM audit_events WHERE action = 'assessment.submitted'",
      )
    ).rows,
  ).toEqual([{ actor_name: "Sam Morgan" }]);
});

it("pauses conflicts and revokes immediately while preserving private drafts for explicit reinstatement", async ({
  database,
  reviewerScenario: s,
}) => {
  expect(await s.respond("report_conflict", "Applicant is a former colleague")).toMatchObject({
    status: "ok",
    value: { status: "conflict" },
  });
  expect(await s.manage("clear_conflict")).toEqual({ status: "invalid", error: "note_required" });
  expect(
    await s.manage("clear_conflict", "No current relationship or financial interest"),
  ).toMatchObject({ status: "ok", value: { status: "invited" } });
  await s.respond("accept");
  await s.save("Retain this private writing");
  const before = await s.read();
  assert(before.draft);
  expect(before.work).toEqual({ available: true });

  const request = async () =>
    (
      await database.client.query<Record<string, unknown>>(
        "SELECT status, closed_by_user_id FROM review_requests WHERE id = $1",
        [s.requestId],
      )
    ).rows;

  await s.manage("cancel");
  expect(await request()).toEqual([{ status: "cancelled", closed_by_user_id: "dana" }]);
  // Ended access reports no work, so the screen keeps unsent writing to copy.
  expect(await s.read()).toMatchObject({
    material: null,
    draft: null,
    work: { available: false, reason: "action_unavailable" },
  });
  expect(
    await s.service.saveDraft(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: before.draft.revision,
      draft: before.draft.content,
    }),
  ).toEqual({ status: "not_found" });
  expect(
    await s.service.submit(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: before.draft.revision,
    }),
  ).toEqual({ status: "not_found" });
  expect(await s.manage("reinstate")).toMatchObject({
    status: "ok",
    value: { status: "accepted" },
  });
  expect(await request()).toEqual([{ status: "outstanding", closed_by_user_id: null }]);
  expect((await s.read()).draft).toEqual(before.draft);
  await database.client.query("UPDATE app_users SET active = false WHERE id = 'sam'");
  expect(await s.service.read(sam, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  await database.client.query("UPDATE app_users SET active = true WHERE id = 'sam'");
  await s.submit();
  expect(await s.respond("report_conflict", "A new relationship has emerged")).toMatchObject({
    status: "ok",
    value: { status: "conflict" },
  });
  const manager = await s.service.forApplication(actor, s.address);
  expect(manager).toMatchObject({
    status: "ok",
    value: [{ conflict: "A new relationship has emerged" }],
  });
  expect(
    (
      await database.client.query("SELECT * FROM assessments WHERE case_id = $1", [
        s.address.publicId,
      ])
    ).rows,
  ).toHaveLength(1);
  await s.manage("clear_conflict", "Relationship assessed; reviewer can proceed");
  expect((await s.read()).assignment).toMatchObject({ status: "invited", hasSubmitted: true });
  expect(await s.respond("decline")).toEqual({ status: "invalid", error: "action_unavailable" });
  expect(await s.respond("accept")).toMatchObject({ status: "ok", value: { status: "submitted" } });
});

it.for([
  { assignment: "a cleared conflict", staleAcceptance: false },
  { assignment: "an assignment with an older conflict clearance", staleAcceptance: true },
])(
  "keeps $assignment awaiting acceptance after the manager ends and reinstates access",
  async ({ staleAcceptance }, { database, reviewerScenario: s, restricted }) => {
    await s.respond("accept");
    const { draft } = await s.read();
    assert(draft);
    await s.respond("report_conflict", "Applicant is a former colleague");
    expect(await s.manage("clear_conflict", "Relationship assessed")).toMatchObject({
      status: "ok",
      value: { status: "invited" },
    });
    const ended = await s.manage("cancel");
    assert(ended.status === "ok");
    if (staleAcceptance) {
      // Older conflict clearances retained the reviewer's previous acceptance timestamp.
      await database.client.query(
        "UPDATE review_assignments SET accepted_at = now() WHERE id = $1",
        [s.assignmentId],
      );
    }

    expect(
      await restricted.manage(actor, {
        ...s.address,
        assignmentId: s.assignmentId,
        commandId: randomUUID(),
        expectedRevision: ended.value.revision,
        action: "reinstate",
        note: "",
      }),
    ).toMatchObject({ status: "ok", value: { status: "invited" } });
    expect(await s.read()).toMatchObject({
      assignment: { status: "invited" },
      material: null,
      draft: null,
      work: { available: false, reason: "action_unavailable" },
    });
    const input = { assignmentId: s.assignmentId, expectedDraftRevision: draft.revision };
    expect(
      await restricted.saveDraft(sam, { ...input, commandId: randomUUID(), draft: draft.content }),
    ).toEqual({ status: "not_found" });
    expect(await restricted.submit(sam, { ...input, commandId: randomUUID() })).toEqual({
      status: "not_found",
    });
    expect(await s.respond("accept")).toMatchObject({
      status: "ok",
      value: { status: "accepted" },
    });
    expect((await s.read()).draft).toEqual(draft);
  },
);

it.for([
  { status: "invited", auditAction: "declined" },
  { status: "accepted", auditAction: "withdrawn" },
])(
  "records $auditAction when a reviewer declines from $status",
  async ({ status, auditAction }, { database, reviewerScenario: s, restricted }) => {
    expect(await s.respond("accept")).toMatchObject({ status: "ok" });
    if (status === "invited") {
      await s.respond("report_conflict", "Applicant is a former colleague");
      expect(await s.manage("clear_conflict", "Relationship assessed")).toMatchObject({
        status: "ok",
        value: { status: "invited" },
      });
      // Older releases kept the prior acceptance timestamp when clearing a conflict.
      await database.client.query(
        "UPDATE review_assignments SET accepted_at = now() WHERE id = $1",
        [s.assignmentId],
      );
    }
    const { assignment } = await s.read();
    expect(assignment.status).toBe(status);
    const declined = await restricted.respond(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedRevision: assignment.revision,
      action: "decline",
      note: "",
    });
    assert(declined.status === "ok");
    expect(declined.value.status).toBe("declined");
    expect(
      await recordedEvents(
        database.client,
        "action IN ('review_assignment.declined', 'review_assignment.withdrawn')",
      ),
    ).toEqual([
      `review_assignment.${auditAction} review_assignment/${s.assignmentId}@${declined.value.revision}`,
    ]);
  },
);

it("keeps the reviewer as the closer of a received request through manager actions", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await s.submit();
  await s.respond("report_conflict", "A new relationship has emerged");

  const snapshot = async () =>
    (
      await database.client.query<Record<string, unknown>>(
        `SELECT r.status, r.closed_by_user_id, r.closed_by_name, r.closed_by_recorded_at, r.closed_by_provenance_interface, r.closed_by_provenance_client_id, r.closed_cause, st.revision
         FROM review_requests r JOIN review_states st ON st.case_id = r.case_id WHERE r.id = $1`,
        [s.requestId],
      )
    ).rows;

  const received = await snapshot();
  expect(received).toMatchObject([
    { status: "received", closed_by_user_id: "sam", closed_by_name: "Sam Morgan" },
  ]);
  expect(
    await s.manage("clear_conflict", "Relationship assessed; reviewer can proceed"),
  ).toMatchObject({ status: "ok" });
  expect(await snapshot()).toEqual(received);
  expect(await s.manage("cancel")).toMatchObject({ status: "ok" });
  expect(await snapshot()).toEqual(received);
  expect(await s.manage("reinstate")).toMatchObject({
    status: "ok",
    value: { status: "invited", hasSubmitted: true },
  });
  expect(await s.respond("accept")).toMatchObject({ status: "ok", value: { status: "submitted" } });
  expect(await snapshot()).toEqual(received);
});

it("sends an amendment notice after the assignment cooldown expires", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await s.submit();
  await database.client.query(
    "UPDATE reviewer_messages SET created_at = now() - interval '61 seconds' WHERE assignment_id = $1 AND kind = 'submission'",
    [s.assignmentId],
  );

  await s.save("Updated assessment", "Corrected reasoning");
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(2);
});

it.for([
  { kind: "submission", count: 99, age: "5 minutes", expected: 1 },
  { kind: "submission", count: 100, age: "5 minutes", expected: 0 },
  { kind: "submission", count: 499, age: "2 hours", expected: 1 },
  { kind: "submission", count: 500, age: "2 hours", expected: 0 },
  { kind: "submission", count: 500, age: "25 hours", expected: 1 },
  { kind: "invitation", count: 500, age: "5 minutes", expected: 1 },
])(
  "saves the assessment and queues $expected notices with $count $kind emails aged $age on another assignment",
  async (
    { kind, count, age, expected },
    { database, reviewerScenario: s, applications, restricted },
  ) => {
    await database.client.query(
      "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE id = $1",
      [s.invitation.commandId],
    );
    const other = await applications.createApplication("Another review");
    const requestId = await s.requestReview(other);
    const invite = await s.service.invite(actor, {
      ...other,
      requestId,
      commandId: randomUUID(),
      dueDate: null,
    });
    assert(invite.status === "ok");
    await database.client.query(
      `INSERT INTO reviewer_messages (id, assignment_id, kind, recipient, status, created_at)
     SELECT gen_random_uuid(), $1, $2, 'manager@example.test', 'sent', now() - $3::interval
     FROM generate_series(1, $4::int)`,
      [invite.value.id, kind, age, count],
    );

    await s.respond("accept");
    await s.save();
    expect(await s.submit(restricted)).toMatchObject({ status: "ok" });
    expect((await s.read()).assessment?.versions).toHaveLength(1);
    expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(expected);
    expect(
      (
        await database.client.query(
          "SELECT id FROM reviewer_messages WHERE assignment_id = $1 AND kind = 'submission'",
          [s.assignmentId],
        )
      ).rows,
    ).toHaveLength(expected);
  },
);

it("preserves successful submission when delivery fails and retries only the notification", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  s.setDeliveryFailure(true);
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect((await s.read()).assignment.notification).toBe("failed");
  const failed = await database.client.query<{ id: string; delivery_token: string }>(
    "SELECT id, delivery_token FROM reviewer_messages WHERE assignment_id = $1 AND kind = 'submission'",
    [s.assignmentId],
  );
  expect(failed.rows).toHaveLength(1);
  s.setDeliveryFailure(false);
  await s.manage("retry_notification");
  expect((await s.read()).assignment.notification).toBe("sent");
  expect((await s.read()).assessment?.versions).toHaveLength(1);

  // The retry reset the same message with a fresh delivery token, so its ID and idempotency key held.
  const retried = await database.client.query<{ id: string; delivery_token: string }>(
    "SELECT id, delivery_token FROM reviewer_messages WHERE assignment_id = $1 AND kind = 'submission'",
    [s.assignmentId],
  );
  expect(retried.rows[0]?.id).toBe(failed.rows[0]?.id);
  expect(retried.rows[0]?.delivery_token).not.toBe(failed.rows[0]?.delivery_token);
});

it("records a submission without queuing a notice for a departed requester", async ({
  database,
  restricted,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, role) VALUES ('alder', 'other', 'program_manager')",
  );
  await database.client.query(
    "DELETE FROM memberships WHERE organization_id = 'alder' AND user_id = $1",
    [actor.userId],
  );

  expect(await s.submit(restricted)).toMatchObject({ status: "ok" });
  expect((await s.read()).assignment.notification).toBeNull();
  expect(s.messages.filter(({ kind }) => kind === "submission")).toEqual([]);
  expect(await restricted.forApplication({ userId: "other" }, s.address)).toMatchObject({
    status: "ok",
    value: [{ id: s.assignmentId, status: "submitted" }],
  });
  expect((await s.read()).assessment?.versions).toHaveLength(1);
});

it.for(["pending", "retried"] as const)(
  "skips a %s notice after the requesting manager loses grant-work permission",
  async (state, { database, db, runtimeUrl, reviewerScenario: s }) => {
    const paused = createReviewerService({
      database: (operation) => withDatabase(runtimeUrl, operation),
      start: async () => false,
    });
    await s.respond("accept");
    await s.save();
    s.setDeliveryFailure(true);
    expect(await s.submit(state === "pending" ? paused : s.service)).toMatchObject({
      status: "ok",
    });
    expect((await s.read()).assignment.notification).toBe(
      state === "pending" ? "pending" : "failed",
    );
    await database.client.query(
      "UPDATE memberships SET role = 'member' WHERE organization_id = 'alder' AND user_id = $1",
      [actor.userId],
    );
    if (state === "retried") {
      await database.client.query(
        "INSERT INTO memberships (organization_id, user_id, role) VALUES ('alder', 'other', 'program_manager')",
      );
      expect(
        await paused.manage(
          { userId: "other" },
          {
            ...s.address,
            assignmentId: s.assignmentId,
            commandId: randomUUID(),
            expectedRevision: (await s.read()).assignment.revision,
            action: "retry_notification",
            note: "",
          },
        ),
      ).toMatchObject({ status: "ok", value: { notification: "pending" } });
    }

    const [work] = await listPendingReviewerMessages(db, 100);
    assert(work?.kind === "submission");
    const activities = createReviewerMessageActivities({
      database: (operation) => withDatabase(runtimeUrl, operation),
      send: async (message) => {
        s.messages.push(message);
      },
      reviewerUrl: () => "https://merit.test/review",
      managerUrl: () => "https://merit.test/manage",
    });
    expect(await activities.sendReviewerMessage(work)).toBe("stopped");
    expect(s.messages.filter(({ kind }) => kind === "submission")).toEqual([]);
    expect((await s.read()).assignment.notification).toBe("failed");
  },
);

it("resets a failed message only in the workspace scope of its own workspace", async ({
  runtimeUrl,
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  s.setDeliveryFailure(true);
  expect(await s.submit()).toMatchObject({ status: "ok" });
  const noticeId = (
    await database.client.query<{ id: string }>(
      "SELECT id FROM reviewer_messages WHERE assignment_id = $1 AND kind = 'submission'",
      [s.assignmentId],
    )
  ).rows[0]!.id;

  const stored = async () =>
    (
      await database.client.query<{ status: string; delivery_token: string }>(
        "SELECT status, delivery_token FROM reviewer_messages WHERE id = $1",
        [noticeId],
      )
    ).rows[0]!;

  const before = await stored();
  expect(before.status).toBe("failed");

  const reset = (scope: Parameters<typeof writeScoped>[1]) =>
    withDatabase(runtimeUrl, (db) =>
      writeScoped(db, scope, async (tx) => {
        const [row] = (
          await tx.execute<{ reset: boolean }>(
            sql`select merit_retry_reviewer_message(${noticeId}) as reset`,
          )
        ).rows;
        return row?.reset;
      }),
    );

  // Another workspace's manager, and the reviewer's assignment scope, cannot reset it.
  expect(await reset({ kind: "workspace", userId: "birch-manager", slug: "birch" })).toBe(false);
  expect(await reset(assignmentScope(sam.userId, s.assignmentId))).toBe(false);
  expect(await reset({ kind: "workspace", userId: sam.userId, slug: "alder" })).toBe(false);
  expect(await stored()).toEqual(before);

  expect(await reset({ kind: "workspace", userId: actor.userId, slug: "alder" })).toBe(true);
  const after = await stored();
  expect(after.status).toBe("pending");
  expect(after.delivery_token).not.toBe(before.delivery_token);
});

it("revives only the newest failed message of its kind", async ({
  database,
  runtimeUrl,
  reviewerScenario: s,
}) => {
  const first = s.invitation.commandId;
  await database.client.query(
    "UPDATE reviewer_messages SET status = 'failed', created_at = now() - interval '2 minutes' WHERE id = $1",
    [first],
  );
  // A resend queues a newer message, which fails too.
  expect(await s.manage("resend")).toMatchObject({ status: "ok" });
  const newer = (
    await database.client.query<{ id: string }>(
      "SELECT id FROM reviewer_messages WHERE assignment_id = $1 AND id <> $2",
      [s.assignmentId, first],
    )
  ).rows[0]!.id;
  await database.client.query("UPDATE reviewer_messages SET status = 'failed' WHERE id = $1", [
    newer,
  ]);

  const reset = (id: string) =>
    withDatabase(runtimeUrl, (db) =>
      writeScoped(db, { kind: "workspace", userId: actor.userId, slug: "alder" }, async (tx) => {
        const [row] = (
          await tx.execute<{ reset: boolean }>(
            sql`select merit_retry_reviewer_message(${id}) as reset`,
          )
        ).rows;
        return row?.reset;
      }),
    );

  const status = async (id: string) =>
    (
      await database.client.query<{ status: string }>(
        "SELECT status FROM reviewer_messages WHERE id = $1",
        [id],
      )
    ).rows[0]?.status;

  expect(await reset(first)).toBe(false);
  expect(await status(first)).toBe("failed");
  expect(await reset(newer)).toBe(true);
  expect(await status(newer)).toBe("pending");
  // Pending is not failed: a second reset finds nothing to revive.
  expect(await reset(newer)).toBe(false);
});

it.for([
  ["expired", "UPDATE review_assignments SET expires_at = now() - interval '1 hour' WHERE id = $1"],
  ["revoked", "UPDATE review_assignments SET status = 'cancelled' WHERE id = $1"],
] as const)(
  "does not revive a failed invitation that is %s",
  async ([, change], { database, runtimeUrl, reviewerScenario: s }) => {
    const id = s.invitation.commandId;
    await database.client.query("UPDATE reviewer_messages SET status = 'failed' WHERE id = $1", [
      id,
    ]);

    const stored = async () =>
      (
        await database.client.query<{ status: string; delivery_token: string }>(
          "SELECT status, delivery_token FROM reviewer_messages WHERE id = $1",
          [id],
        )
      ).rows[0]!;

    const reset = () =>
      withDatabase(runtimeUrl, (db) =>
        writeScoped(db, { kind: "workspace", userId: actor.userId, slug: "alder" }, async (tx) => {
          const [row] = (
            await tx.execute<{ reset: boolean }>(
              sql`select merit_retry_reviewer_message(${id}) as reset`,
            )
          ).rows;
          return row?.reset;
        }),
      );

    const before = await stored();
    await database.client.query(change, [s.assignmentId]);
    expect(await reset()).toBe(false);
    expect(await stored()).toEqual(before);
  },
);

it("keeps a failed notice available for the manager when an amendment email is suppressed", async ({
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  s.setDeliveryFailure(true);
  expect(await s.submit()).toMatchObject({ status: "ok" });

  s.setDeliveryFailure(false);
  await s.save("Updated reasoning", "Clarified the evidence");
  expect(await s.submit()).toMatchObject({ status: "ok" });
  expect((await s.read()).assignment.notification).toBe("failed");
  expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(0);

  await s.manage("retry_notification");
  expect(s.messages.filter((message) => message.kind === "submission")).toHaveLength(1);
  expect((await s.read()).assessment?.versions).toHaveLength(2);
});

it("records an accepted reviewer message after the sender loses workspace access", async ({
  runtimeUrl,
  database,
  reviewerScenario: s,
}) => {
  // Replay the committed invitation with its original message still awaiting acknowledgement.
  await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
    s.invitation.commandId,
  ]);
  const service = createInlineReviewerService({
    database: (operation) => withDatabase(runtimeUrl, operation),
    send: async () => {
      await database.client.query(
        "DELETE FROM memberships WHERE user_id = $1 AND organization_id = 'alder'",
        [actor.userId],
      );
    },
    reviewerUrl: () => "https://merit.test/review",
    managerUrl: () => "https://merit.test/manage",
  });
  expect(await service.invite(actor, s.invitation)).toEqual({ status: "not_found" });

  const message = async () =>
    (
      await database.client.query<{ status: string; delivery_token: string }>(
        "SELECT status, delivery_token FROM reviewer_messages WHERE id = $1",
        [s.invitation.commandId],
      )
    ).rows[0]!;

  const receipt = await message();
  expect(receipt.status).toBe("sent");
  await withDatabase(runtimeUrl, async (db) => {
    await expect(
      db.execute(
        sql`UPDATE reviewer_messages SET status = 'failed' WHERE id = ${s.invitation.commandId}`,
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });

    const acknowledge = (token: string) =>
      db.execute(
        sql`select merit_finish_reviewer_message(${s.invitation.commandId}, ${token}, 'failed')`,
      );

    await expect(acknowledge(randomUUID())).rejects.toMatchObject({
      cause: { message: "Reviewer delivery acknowledgement did not match a message" },
    });
    await acknowledge(receipt.delivery_token);
  });
  expect((await message()).status).toBe("sent");
});

it("hides an assignment from a manager in another workspace", async ({ reviewerScenario: s }) => {
  expect(
    await s.service.manage(
      { userId: "birch-manager" },
      {
        ...s.address,
        assignmentId: s.assignmentId,
        commandId: randomUUID(),
        expectedRevision: 0,
        action: "cancel",
        note: "",
      },
    ),
  ).toEqual({ status: "not_found" });
  expect(await s.read()).toMatchObject({ assignment: { status: "invited" } });
});

it("limits invitation resends to one per recipient each minute", async ({
  database,
  reviewerScenario: s,
}) => {
  expect(await s.manage("resend")).toEqual({ status: "limited" });

  await database.client.query(
    "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE assignment_id = $1",
    [s.assignmentId],
  );

  expect(await s.manage("resend")).toMatchObject({ status: "ok" });
});

it("rejects a response to an expired invitation", async ({ database, reviewerScenario: s }) => {
  await database.client.query(
    "UPDATE review_assignments SET expires_at = now() - interval '1 hour' WHERE id = $1",
    [s.assignmentId],
  );

  expect(await s.respond("accept")).toEqual({ status: "expired" });
  expect(await s.read()).toMatchObject({ assignment: { status: "invited" }, material: null });
});

it("accepts an open invitation after a resend but detects a later participation change", async ({
  database,
  reviewerScenario: s,
}) => {
  const original = (await s.read()).assignment;
  await database.client.query(
    "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE assignment_id = $1",
    [s.assignmentId],
  );
  expect(await s.manage("resend")).toMatchObject({ status: "ok" });

  const accept = () =>
    s.service.respond(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedRevision: original.revision,
      action: "accept",
      note: "",
    });

  expect(await accept()).toMatchObject({ status: "ok" });
  expect(await s.respond("report_conflict", "I know the applicant")).toMatchObject({
    status: "ok",
  });
  expect(await s.manage("clear_conflict", "Reviewed the relationship")).toMatchObject({
    status: "ok",
  });
  expect(await accept()).toEqual({ status: "conflict" });
});

it("lets the reviewer answer an expired invitation after the manager resends it", async ({
  database,
  reviewerScenario: s,
}) => {
  await database.client.query(
    "UPDATE review_assignments SET expires_at = now() - interval '1 hour' WHERE id = $1",
    [s.assignmentId],
  );
  await database.client.query(
    "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE assignment_id = $1",
    [s.assignmentId],
  );
  expect(await s.manage("resend")).toMatchObject({ status: "ok" });

  expect(await s.respond("decline")).toMatchObject({ status: "ok" });
  expect(await s.read()).toMatchObject({
    assignment: { status: "declined" },
    material: null,
    draft: null,
  });
});

it("withholds an invitation while the reviewer's membership cannot assess grants", async ({
  database,
  reviewerScenario: s,
}) => {
  const revision = (await s.read()).assignment.revision;
  await database.client.query("UPDATE memberships SET role = 'member' WHERE user_id = 'sam'");
  expect(await s.service.list(sam)).toEqual({ status: "ok", value: [] });
  expect(await s.service.read(sam, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  expect(
    await s.service.respond(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedRevision: revision,
      action: "accept",
      note: "",
    }),
  ).toEqual({ status: "not_found" });
  await database.client.query("UPDATE memberships SET role = 'reviewer' WHERE user_id = 'sam'");
  expect(await s.read()).toMatchObject({ assignment: { status: "invited", revision } });
});

it("ends staff review access when their membership is removed and requires explicit reinstatement", async ({
  database,
  reviewerScenario: s,
}) => {
  const organization = (
    await database.client.query<{ id: string }>("SELECT id FROM organizations WHERE slug = 'alder'")
  ).rows[0]!.id;
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, 'sam', 'program_manager') ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'program_manager'",
    [organization],
  );
  await s.respond("accept");
  await s.save("Staff private draft");
  const page = await s.read();
  assert(page.draft);
  await database.client.query("DELETE FROM memberships WHERE user_id = 'sam'");
  expect(await s.service.list(sam)).toEqual({ status: "ok", value: [] });
  expect(await s.service.read(sam, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  expect(
    await s.service.respond(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedRevision: page.assignment.revision,
      action: "report_conflict",
      note: "Old membership",
    }),
  ).toEqual({ status: "not_found" });
  expect(
    await s.service.submit(sam, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: page.draft.revision,
    }),
  ).toEqual({ status: "not_found" });
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, 'sam', 'program_manager') ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'program_manager'",
    [organization],
  );
  expect(await s.service.read(sam, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  await s.manage("cancel");
  await s.manage("reinstate");
  expect((await s.read()).draft).toEqual(page.draft);
});

// Disabled accounts cannot access assignments, so reinstating one would report the request
// outstanding while nobody can ever work on it.
it.for(["accepted", "unbound"] as const)(
  "refuses to reinstate an %s assignment for a reviewer whose account is disabled",
  async (state, { database, reviewerScenario: s }) => {
    if (state === "accepted") {
      await s.respond("accept");
    }
    await s.manage("cancel");
    await database.client.query("UPDATE app_users SET active = false WHERE id = 'sam'");

    expect(await s.manage("reinstate")).toEqual({
      status: "invalid",
      error: "workspace_membership_required",
    });
    expect(await s.service.forApplication(actor, s.address)).toMatchObject({
      status: "ok",
      value: [{ id: s.assignmentId, status: "cancelled" }],
    });
  },
);

it("rejects changing a submitted assessment's author", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit()).toMatchObject({ status: "ok" });

  await expect(
    database.client.query("UPDATE assessments SET author_user_id = 'other' WHERE id = $1", [
      s.assignmentId,
    ]),
  ).rejects.toThrow("authorship is immutable");
});

it("rejects deleting a submitted assessment's audit history", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit()).toMatchObject({ status: "ok" });

  await expect(
    database.client.query("DELETE FROM audit_events WHERE assignment_id = $1", [s.assignmentId]),
  ).rejects.toThrow("Recorded audit events cannot be changed");
});

it("reads assignment history separately with paging and current manager access", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await s.submit();
  const input = { ...s.address, assignmentId: s.assignmentId, limit: 1 };
  const first = await s.service.history(actor, input);
  assert(first.status === "ok" && first.value.nextCursor);
  expect(first.value.entries[0]?.action).toBe("assessment.submitted");
  const second = await s.service.history(actor, { ...input, after: first.value.nextCursor });
  assert(second.status === "ok");
  expect(second.value.entries[0]?.action).toBe("review_assignment.accepted");
  expect(await s.service.history({ userId: "birch-manager" }, input)).toEqual({
    status: "not_found",
  });
  expect(await s.service.history(actor, { ...input, after: "invalid" })).toEqual({
    status: "invalid",
    error: "invalid_input",
  });
  const assignments = await s.service.forApplication(actor, s.address);
  assert(assignments.status === "ok");
  expect(assignments.value[0]).not.toHaveProperty("history");
  await database.client.query(
    "UPDATE memberships SET role = 'member' WHERE organization_id='alder' AND user_id='dana'",
  );
  expect(await s.service.history(actor, input)).toEqual({ status: "not_found" });
});

it("requires an assignment membership and scopes My work to its workspace", async ({
  database,
  reviewerScenario: s,
}) => {
  await expect(
    database.client.query("UPDATE review_assignments SET membership_id = NULL WHERE id = $1", [
      s.assignmentId,
    ]),
  ).rejects.toMatchObject({ code: "23502" });
  expect(await s.service.list(sam, { workspaceSlug: "alder" })).toMatchObject({
    status: "ok",
    value: [{ id: s.assignmentId, workspaceSlug: "alder" }],
  });
  expect(await s.service.list(sam, { workspaceSlug: "birch" })).toEqual({ status: "not_found" });
  expect(
    await s.service.read(sam, { assignmentId: s.assignmentId, workspaceSlug: "birch" }),
  ).toEqual({ status: "not_found" });
});

it("requires the invited membership even before acceptance", async ({
  database,
  reviewerScenario: s,
}) => {
  const other = { userId: "other" };
  expect(await s.service.read(other, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  await database.client.query("UPDATE memberships SET email = NULL WHERE user_id = 'sam'");
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('alder', 'other', 'sam@example.test', 'reviewer')",
  );
  expect(await s.service.list(other, { workspaceSlug: "alder" })).toEqual({
    status: "ok",
    value: [],
  });
  expect(await s.service.read(other, { assignmentId: s.assignmentId })).toEqual({
    status: "not_found",
  });
  expect(
    await s.service.respond(other, {
      assignmentId: s.assignmentId,
      commandId: randomUUID(),
      expectedRevision: 0,
      action: "accept",
      note: "",
    }),
  ).toEqual({ status: "not_found" });
  expect(await s.respond("accept")).toMatchObject({ status: "ok" });
});

it("reconciles all pages and retries a missed reviewer message start on the next scan", async ({
  database,
  reviewerScenario: s,
}) => {
  // Give each cloned request its own contact so all the requests can be outstanding.
  const { rows } = await database.client.query<{ id: string }>(
    `WITH recipients AS (
       INSERT INTO contacts (organization_id, name, email)
       SELECT organization_id, name, email FROM contacts CROSS JOIN generate_series(1, 101)
       WHERE id = $1
       RETURNING id
     ), requests AS (
       INSERT INTO review_requests (organization_id, case_id, id, contact_id, reviewer,
         material_version, criteria_round_id, criteria_version, status, position)
       SELECT organization_id, case_id, gen_random_uuid(), recipients.id, reviewer,
         material_version, criteria_round_id, criteria_version, status,
         position + row_number() OVER (ORDER BY recipients.id)
       FROM review_requests CROSS JOIN recipients WHERE review_requests.id = $2
       RETURNING id
     ), assignments AS (
       INSERT INTO review_assignments (id, organization_id, case_id, request_id, email,
         reviewer_user_id, membership_id, manager_user_id, manager_name, manager_email, expires_at)
       SELECT requests.id, organization_id, case_id, requests.id, email,
         reviewer_user_id, membership_id, manager_user_id, manager_name, manager_email, expires_at
       FROM review_assignments CROSS JOIN requests WHERE review_assignments.id = $3
       RETURNING id, email
     )
     INSERT INTO reviewer_messages (id, assignment_id, kind, recipient)
     SELECT id, id, 'invitation', email FROM assignments
     RETURNING id`,
    [s.contactId, s.requestId, s.assignmentId],
  );
  const expected = rows.map(({ id }) => id).sort();
  expect(expected).toHaveLength(101);
  const workerUrl = await database.createRuntimeConnection("worker");
  const attempted: ReviewerMessageWork[] = [];
  const running = new Set<string>();
  let unavailable = true;

  const reconcile = () =>
    reconcileReviewerMessages({
      database: (operation) => withDatabase(workerUrl, operation),
      start: async (work) => {
        attempted.push(work);
        if (unavailable && work.messageId === expected[99]) {
          return "failed";
        }
        if (running.has(work.messageId)) {
          return "exists";
        }
        running.add(work.messageId);
        return "started";
      },
    });

  const messages = expected.map((id) => ({
    messageId: id,
    assignmentId: id,
    kind: "invitation",
    userId: actor.userId,
  }));

  expect(await reconcile()).toEqual({ listed: 101, started: 100 });
  expect(attempted.splice(0)).toEqual(messages);
  unavailable = false;
  expect(await reconcile()).toEqual({ listed: 101, started: 1 });
  expect(attempted.splice(0)).toEqual(messages);
  expect(await reconcile()).toEqual({ listed: 101, started: 0 });
});

it("lists unfinished reviewer messages across workspaces for reconciliation, newest and deliverable only", async ({
  db,
  database,
  reviewerScenario: s,
}) => {
  const pending = () => listPendingReviewerMessages(db, 100);

  const status = (id: string, value: string) =>
    database.client.query("UPDATE reviewer_messages SET status = $2 WHERE id = $1", [id, value]);

  const invitationId = s.invitation.commandId;

  expect(await pending()).toEqual([]);

  // A message acknowledged by nobody is listed with the member it acts for: the manager.
  await status(invitationId, "pending");
  expect(await pending()).toEqual([
    {
      messageId: invitationId,
      assignmentId: s.assignmentId,
      kind: "invitation",
      userId: actor.userId,
    },
  ]);

  // A newer invitation replaces it.
  await database.client.query(
    "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE assignment_id = $1",
    [s.assignmentId],
  );
  expect(await s.manage("resend")).toMatchObject({ status: "ok" });
  const newer = (
    await database.client.query<{ id: string }>(
      "SELECT id FROM reviewer_messages WHERE assignment_id = $1 AND id <> $2",
      [s.assignmentId, invitationId],
    )
  ).rows[0]!.id;
  await status(newer, "pending");
  expect((await pending()).map((work) => work.messageId)).toEqual([newer]);

  // A failed or sent message is finished, and an expired invitation cannot be delivered.
  await status(newer, "failed");
  expect(await pending()).toEqual([]);
  await status(newer, "pending");
  await database.client.query(
    "UPDATE review_assignments SET expires_at = now() - interval '1 minute' WHERE id = $1",
    [s.assignmentId],
  );
  expect(await pending()).toEqual([]);
});

it("lists a pending message only while its actor could still deliver it", async ({
  db,
  database,
  runtimeUrl,
  reviewerScenario: s,
}) => {
  const listed = async () =>
    (await listPendingReviewerMessages(db, 100)).map(({ messageId }) => messageId);

  const invitationId = s.invitation.commandId;
  await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
    invitationId,
  ]);
  expect(await listed()).toEqual([invitationId]);

  await database.client.query("UPDATE app_users SET active = false WHERE id = $1", [actor.userId]);
  expect(await listed()).toEqual([]);
  await database.client.query("UPDATE app_users SET active = true WHERE id = $1", [actor.userId]);
  expect(await listed()).toEqual([invitationId]);

  await database.client.query(
    "UPDATE memberships SET role='member' WHERE user_id = $1 AND organization_id = 'alder'",
    [actor.userId],
  );
  expect(await listed()).toEqual([]);
  const activities = createReviewerMessageActivities({
    database: (operation) => withDatabase(runtimeUrl, operation),
    send: async () => {
      throw new Error("A demoted manager cannot send the queued invitation");
    },
    reviewerUrl: () => "https://merit.test/review",
    managerUrl: () => "https://merit.test/manage",
  });
  expect(
    await activities.sendReviewerMessage({
      userId: actor.userId,
      assignmentId: s.assignmentId,
      kind: "invitation",
      messageId: invitationId,
    }),
  ).toBe("stopped");
  await database.client.query(
    "UPDATE memberships SET role='program_manager' WHERE user_id = $1 AND organization_id = 'alder'",
    [actor.userId],
  );

  // The acting manager must still belong to the workspace.
  await database.client.query(
    "CREATE TEMP TABLE removed AS SELECT * FROM memberships WHERE organization_id = 'alder' AND user_id = $1",
    [actor.userId],
  );
  await database.client.query(
    "DELETE FROM memberships WHERE organization_id = 'alder' AND user_id = $1",
    [actor.userId],
  );
  expect(await listed()).toEqual([]);
  await database.client.query("INSERT INTO memberships SELECT * FROM removed");
  await database.client.query("DROP TABLE removed");
  expect(await listed()).toEqual([invitationId]);

  await database.client.query(
    "UPDATE organizations SET kind = 'demo', demo_expires_at = now() - interval '1 hour', demo_seed_version = 1 WHERE id = 'alder'",
  );
  expect(await listed()).toEqual([]);
});

it("lists a pending submission notice for the manager once the reviewer cannot act", async ({
  db,
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit()).toMatchObject({ status: "ok" });
  await database.client.query(
    "UPDATE reviewer_messages SET status = 'pending' WHERE assignment_id = $1 AND kind = 'submission'",
    [s.assignmentId],
  );

  const work = await listPendingReviewerMessages(db, 100);

  expect(work).toEqual([
    expect.objectContaining({
      assignmentId: s.assignmentId,
      kind: "submission",
      userId: sam.userId,
    }),
  ]);
  const page = await listPendingReviewerMessages(db, 100, work[0]?.messageId);
  expect(page).toEqual([]);

  const actors = async () =>
    (await listPendingReviewerMessages(db, 100)).map(({ userId }) => userId);

  // The notice goes to the requesting manager, who can deliver it without the reviewer.
  await database.client.query("UPDATE app_users SET active = false WHERE id = $1", [sam.userId]);
  expect(await actors()).toEqual([actor.userId]);
  await database.client.query("UPDATE app_users SET active = true WHERE id = $1", [sam.userId]);
  expect(await actors()).toEqual([sam.userId]);

  await database.client.query(
    "UPDATE memberships SET role = 'member' WHERE organization_id='alder' AND user_id=$1",
    [sam.userId],
  );
  expect(await actors()).toEqual([actor.userId]);

  // With neither the reviewer nor the manager able to act, nobody is left to deliver it.
  await database.client.query("UPDATE app_users SET active = false WHERE id IN ($1, $2)", [
    sam.userId,
    actor.userId,
  ]);
  expect(await actors()).toEqual([]);
});

it("answers a committed reviewer message when only the reads that wait for its outcome fail", async ({
  runtimeUrl,
  database,
  reviewerScenario: s,
}) => {
  await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
    s.invitation.commandId,
  ]);
  let readsFail = false;
  let reported = 0;
  const service = createReviewerService({
    database: (operation) =>
      readsFail ? Promise.reject(new Error("database down")) : withDatabase(runtimeUrl, operation),
    // The workflow starts after the commit; from here on the request's outcome reads fail.
    start: async () => {
      readsFail = true;
      return true;
    },
    wait: { timeoutMs: 50, intervalMs: 1 },
    onOutcomeError: () => {
      reported += 1;
      readsFail = false;
    },
  });

  expect(await service.invite(actor, s.invitation)).toMatchObject({
    status: "ok",
    value: { id: s.assignmentId },
  });
  expect(reported).toBe(1);
  const message = await database.client.query<{ status: string }>(
    "SELECT status FROM reviewer_messages WHERE id = $1",
    [s.invitation.commandId],
  );
  expect(message.rows[0]?.status).toBe("pending");
});
it.for(["first invitation", "retry"] as const)(
  "retains the assignment and queued message when the database stays down after the %s commits",
  async (attempt, { runtimeUrl, database, applications, reviewerScenario: s }) => {
    let invitation = s.invitation;
    if (attempt === "first invitation") {
      // The same reviewer can receive a new invitation after the recipient cooldown.
      await database.client.query(
        "UPDATE reviewer_messages SET created_at = now() - interval '2 minutes' WHERE id = $1",
        [s.invitation.commandId],
      );
      const address = await applications.createApplication("Second review");
      invitation = {
        ...invitation,
        ...address,
        requestId: await s.requestReview(address),
        commandId: randomUUID(),
      };
    } else {
      await database.client.query("UPDATE reviewer_messages SET status = 'pending' WHERE id = $1", [
        invitation.commandId,
      ]);
    }
    let readsFail = false;
    let reported = 0;
    const service = createReviewerService({
      database: (operation) =>
        readsFail
          ? Promise.reject(new Error("database down"))
          : withDatabase(runtimeUrl, operation),
      start: async () => {
        readsFail = true;
        return true;
      },
      wait: { timeoutMs: 50, intervalMs: 1 },
      // Only reports: the database stays down, so the response itself cannot be read either.
      onOutcomeError: () => {
        reported += 1;
      },
    });

    // The response is the manager's assignment row, which needs a read; no data is invented.
    await expect(service.invite(actor, invitation)).rejects.toThrow("database down");
    expect(reported).toBe(1);
    const persisted = await database.client.query<{ request_id: string; status: string }>(
      `SELECT a.request_id, m.status FROM review_assignments a
     JOIN reviewer_messages m ON m.assignment_id = a.id
     WHERE a.id = $1 AND m.id = $1`,
      [invitation.commandId],
    );
    expect(persisted.rows).toEqual([{ request_id: invitation.requestId, status: "pending" }]);
  },
);

it("keeps submitted assessments readable and rejects reviewer and manager changes after the round ends", async ({
  database,
  rounds,
  reviewerScenario: s,
}) => {
  expect(await s.respond("accept")).toMatchObject({ status: "ok" });
  expect(await s.save()).toMatchObject({ status: "ok" });
  expect(await s.submit()).toMatchObject({ status: "ok" });
  const before = await s.read();
  await database.client.query("UPDATE funding_rounds SET ended_at = now() WHERE id = $1", [
    rounds.pageInput.publicId,
  ]);
  expect((await s.read()).assessment).toEqual(before.assessment);
  const ended = { status: "invalid", error: "round_ended" };
  expect(await s.respond("report_conflict", "Late conflict")).toEqual(ended);
  expect(await s.save("A late amendment", "Late basis")).toEqual(ended);
  expect(await s.submit()).toEqual(ended);
  expect(await s.manage("cancel")).toEqual(ended);
});
