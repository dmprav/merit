import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { editFundingApplication } from "@merit/applications/server";
import { withAuditFailure } from "@merit/audit/testing";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { confirmDecisionConditions, recordCommitteeDecision } from "@merit/decisions/server";
import { decisionOf } from "@merit/decisions/testing";
import { actor } from "@merit/organizations/testing/workspace";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { saveApplicationReview } from "@merit/reviews/server";
import { closeOutstandingCaseReviews } from "@merit/reviews/server/integrations";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { endRound } from "@merit/rounds/server";

import {
  getFundingApplicationContent,
  getFundingApplicationPage,
  listWorkspaceActivity,
  readClosureFacts,
  readRoundClosure,
} from "../src/server";
import { applicationWork } from "./application-work";
import { contactWork } from "./contact-work";
import { roundTest } from "./round-test";

const it = roundTest.extend("closure", async ({ db, rounds }) => {
  const { workspaceSlug, publicId } = rounds.pageInput;
  const address = { workspaceSlug, publicId };

  const preview = async () => {
    const result = await readRoundClosure(db, actor, address);
    assert(result.status === "ok");
    return result.summary;
  };

  const end = (expectedToken: string, as = actor) =>
    endRound(
      db,
      as,
      { ...address, expectedToken },
      {
        readFacts: readClosureFacts,
        closeReviews: closeOutstandingCaseReviews,
      },
    );

  return { address, preview, end };
});

it("records permanent closure of an empty round once, with actor, time and totals", async ({
  db,
  closure,
}) => {
  const preview = await closure.preview();
  expect(preview).toMatchObject({
    funded: 0,
    declined: 0,
    outstandingReviews: 0,
    unresolved: [],
    endedAt: null,
  });
  expect(await closure.end(preview.token, { userId: "birch-manager" })).toEqual({
    status: "not_found",
  });
  expect(await closure.end(preview.token)).toEqual({ status: "ok" });
  expect(await closure.end(preview.token)).toEqual({ status: "ended" });
  expect((await closure.preview()).endedAt).toBeTruthy();
  const activity = await listWorkspaceActivity(db, actor, {
    workspaceSlug: closure.address.workspaceSlug,
    roundId: closure.address.publicId,
  });
  assert(activity.status === "ok");
  expect(activity.entries.filter((entry) => entry.action === "round.ended")).toMatchObject([
    { actor: "Dana Reed" },
  ]);
});

it("requires decisions only for participating applications and confirms conditions for their exact revision", async ({
  db,
  rounds,
  closure,
}) => {
  const application = await rounds.createApplication("Conditional grant");
  const other = await rounds.createApplication("Withdrawn grant");
  expect(
    await editFundingApplication(
      db,
      actor,
      {
        ...other,
        expectedRevision: 0,
        change: { action: "withdraw", withdrawnOn: "2025-01-01", reason: "Applicant withdrew." },
      },
      applicationWork,
    ),
  ).toMatchObject({ status: "ok" });
  const initial = await closure.preview();
  expect(initial.unresolved).toEqual([
    {
      publicId: application.publicId,
      title: "Conditional grant",
      reason: "undecided",
      decisionRevision: 0,
    },
  ]);
  expect(await closure.end(initial.token)).toEqual({ status: "unresolved" });

  const record = (expectedRevision: number, overrides: Parameters<typeof decisionOf>[0]) =>
    recordCommitteeDecision(db, actor, {
      ...application,
      expectedRevision,
      decision: decisionOf(overrides),
    });

  expect(
    await record(0, { outcome: "Defer", amount: { minorUnits: "0", currency: "EUR" } }),
  ).toMatchObject({ status: "ok" });
  expect((await closure.preview()).unresolved).toMatchObject([{ reason: "deferred" }]);
  await rounds.recommendApplication(application, "5000");
  const conditional = {
    outcome: "Fund with conditions",
    conditions: "Receive permit",
    changeExplanation: "Committee reconvened.",
  } as const;
  expect(await record(1, conditional)).toMatchObject({ status: "ok" });
  const pending = await closure.preview();
  expect(pending).toMatchObject({
    funded: 1,
    committed: { minorUnits: "5000" },
    unresolved: [{ reason: "conditions", conditions: "Receive permit" }],
  });
  expect(
    await confirmDecisionConditions(db, actor, { ...application, expectedRevision: 1 }),
  ).toEqual({ status: "conflict" });
  expect(
    await confirmDecisionConditions(db, actor, { ...application, expectedRevision: 2 }),
  ).toEqual({ status: "ok" });
  const confirmed = await closure.preview();
  expect(confirmed.unresolved).toEqual([]);
  expect(await record(2, { ...conditional, conditions: "Receive revised permit" })).toMatchObject({
    status: "ok",
  });
  expect(await closure.end(confirmed.token)).toEqual({ status: "conflict" });
  const history = (await getFundingApplicationPage(db, actor, application))!.decision.versions;
  expect(history[0]?.conditionsConfirmedAt).toBeUndefined();
  expect(history[1]?.conditionsConfirmedAt).toBeTruthy();
  const change = await getFundingApplicationContent(db, actor, {
    workspaceSlug: application.workspaceSlug,
    applicationId: application.publicId,
    section: "decision_change",
    revision: 2,
  });
  assert(change.status === "ok");
  expect(JSON.parse(change.content)).toMatchObject({
    revision: 2,
    conditionsConfirmedAt: history[1]?.conditionsConfirmedAt,
  });
  expect((await closure.preview()).unresolved).toMatchObject([{ decisionRevision: 3 }]);
});

it("rechecks outstanding requests at confirmation and rolls back their closure when auditing fails", async ({
  db,
  database,
  rounds,
  closure,
}) => {
  const application = await rounds.createApplication("Declined grant");
  await rounds.recommendApplication(application, "3000");
  expect(
    await recordCommitteeDecision(db, actor, {
      ...application,
      expectedRevision: 0,
      decision: decisionOf({ outcome: "Decline", amount: { minorUnits: "0", currency: "EUR" } }),
    }),
  ).toMatchObject({ status: "ok" });
  const beforeReview = await closure.preview();
  const contact = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug: "alder",
      action: "create",
      contactId: randomUUID(),
      details: { name: "Rae Reader", email: "rae@example.test", affiliation: "" },
    },
    contactWork,
  );
  assert(contact.status === "ok");
  expect(
    await saveApplicationReview(db, actor, {
      ...application,
      expectedRevision: reviewRevisionSchema.parse(0),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: {
        action: "request",
        id: randomUUID(),
        contactId: contact.contact.id,
        replacesId: null,
      },
    }),
  ).toMatchObject({ status: "ok" });
  expect(await closure.end(beforeReview.token)).toEqual({ status: "conflict" });
  const preview = await closure.preview();
  expect(preview).toMatchObject({ outstandingReviews: 1, declined: 1 });
  await withAuditFailure(database.client, async () => {
    await expect(closure.end(preview.token)).rejects.toThrow();
  });
  expect(await closure.preview()).toEqual(preview);
  expect(await closure.end(preview.token)).toEqual({ status: "ok" });
  const applicationPage = await getFundingApplicationPage(db, actor, application);
  expect(applicationPage?.application.reviews.requests).toMatchObject([
    { status: "cancelled", closedBy: { cause: "round_ended" } },
  ]);
});

it("waits for an in-flight amendment and refuses to end on the previous decision", async ({
  db,
  rounds,
  closure,
  locks,
}) => {
  const application = await rounds.createApplication("Last committee decision");
  await rounds.recommendApplication(application, "5000");
  expect(
    await recordCommitteeDecision(db, actor, {
      ...application,
      expectedRevision: 0,
      decision: decisionOf(),
    }),
  ).toMatchObject({ status: "ok" });
  const preview = await closure.preview();
  const result = await locks.race(
    (tx) =>
      recordCommitteeDecision(tx, actor, {
        ...application,
        expectedRevision: 1,
        decision: decisionOf({
          changeExplanation: "Committee corrected the reason.",
          reason: "Corrected reason.",
        }),
      }),
    (tx) =>
      endRound(
        tx,
        actor,
        { ...closure.address, expectedToken: preview.token },
        {
          readFacts: readClosureFacts,
          closeReviews: closeOutstandingCaseReviews,
        },
      ),
  );
  expect(result).toEqual({ status: "conflict" });
  expect((await closure.preview()).endedAt).toBeNull();
});
