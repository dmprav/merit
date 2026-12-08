import { randomUUID } from "node:crypto";

import { assert, expect, expectTypeOf } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { editFundingApplication } from "@merit/applications/server";
import { withAuditFailure } from "@merit/audit/testing";
import { changeWorkspaceContact } from "@merit/contacts/server";
import type { Database } from "@merit/db";
import { confirmDecisionConditions, recordCommitteeDecision } from "@merit/decisions/server";
import { confirmPreparedConditions } from "@merit/decisions/server/demo";
import { decisionOf } from "@merit/decisions/testing";
import { actor } from "@merit/organizations/testing/workspace";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { saveApplicationReview } from "@merit/reviews/server";
import { closeReviewsForRoundClosure } from "@merit/reviews/server/integrations";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import type { LockedFundingRound } from "@merit/rounds/locks";
import { createFundingRound, endRound } from "@merit/rounds/server";
import { endPreparedRound } from "@merit/rounds/server/demo";

import {
  getFundingApplicationContent,
  getFundingApplicationPage,
  listWorkspaceActivity,
  readLockedRoundClosureFacts,
  readRoundClosure,
} from "../src/server";
import {
  readClosureFacts,
  readLatestClosureActivity,
} from "../src/server/persistence/round-closure";
import { applicationWork } from "./application-work";
import { contactWork } from "./contact-work";
import { roundTest } from "./round-test";

const requestReview = async (
  db: Database,
  application: { workspaceSlug: string; publicId: string },
  requestId = randomUUID(),
) => {
  const contact = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug: application.workspaceSlug,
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
        id: requestId,
        contactId: contact.contact.id,
        replacesId: null,
      },
    }),
  ).toMatchObject({ status: "ok" });
};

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
        readFacts: readLockedRoundClosureFacts,
        closeReviews: closeReviewsForRoundClosure,
      },
    );

  /** A dated closure of the round through the prepared writer the demo seed uses. */
  const endPrepared = (endedAt: Date) =>
    db.transaction((tx) =>
      endPreparedRound(tx, {
        organizationId: "alder",
        roundId: address.publicId,
        actorUserId: actor.userId,
        endedAt,
        readFacts: async (round) => {
          const closing = { ...round, id: address.publicId, organizationId: "alder" };
          return {
            ...(await readClosureFacts(tx, closing)),
            latestActivityAt: await readLatestClosureActivity(tx, closing),
          };
        },
      }),
    );

  return { address, preview, end, endPrepared };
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
    endedBy: null,
    conditionsConfirmed: [],
  });
  expect(await closure.end(preview.token, { userId: "birch-manager" })).toEqual({
    status: "not_found",
  });
  expect(await closure.end(preview.token)).toEqual({ status: "ok" });
  expect(await closure.end(preview.token)).toEqual({ status: "ended" });
  const ended = await closure.preview();
  expect(ended.endedAt).toBeTruthy();
  expect(ended.endedBy).toBe("Dana Reed");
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
  expect(confirmed.conditionsConfirmed).toEqual([
    { publicId: application.publicId, title: "Conditional grant" },
  ]);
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
  expect(await closure.preview()).toMatchObject({
    unresolved: [{ decisionRevision: 3 }],
    conditionsConfirmed: [],
  });
});

it("rechecks outstanding requests at confirmation and rolls back their closure when auditing fails", async ({
  db,
  database,
  rounds,
  closure,
}) => {
  const applications = [
    await rounds.createApplication("Declined grant"),
    await rounds.createApplication("Another declined grant"),
  ];
  for (const application of applications) {
    await rounds.recommendApplication(application, "3000");
    expect(
      await recordCommitteeDecision(db, actor, {
        ...application,
        expectedRevision: 0,
        decision: decisionOf({ outcome: "Decline", amount: { minorUnits: "0", currency: "EUR" } }),
      }),
    ).toMatchObject({ status: "ok" });
  }
  const beforeReview = await closure.preview();
  const requestId = randomUUID();
  for (const application of applications) {
    await requestReview(db, application, requestId);
  }
  expect(await closure.end(beforeReview.token)).toEqual({ status: "conflict" });
  const preview = await closure.preview();
  expect(preview).toMatchObject({ outstandingReviews: 2, declined: 2 });
  await withAuditFailure(database.client, async () => {
    await expect(closure.end(preview.token)).rejects.toThrow();
  });
  expect(await closure.preview()).toEqual(preview);
  expect(await closure.end(preview.token)).toEqual({ status: "ok" });
  for (const application of applications) {
    const applicationPage = await getFundingApplicationPage(db, actor, application);
    expect(applicationPage?.application.reviews.requests).toMatchObject([
      { id: requestId, status: "cancelled", closedBy: { cause: "round_ended" } },
    ]);
  }
});

it("keeps review requests in a sibling round when closure receives the wrong case", async ({
  db,
  rounds,
}) => {
  expectTypeOf<LockedFundingRound<"share">>().not.toMatchTypeOf<
    Parameters<typeof closeReviewsForRoundClosure>[0]
  >();

  const application = await rounds.createApplication("Grant in another round");
  await requestReview(db, application);
  const { workspaceSlug } = application;
  const round = await createFundingRound(db, actor, {
    workspaceSlug,
    title: "Round to close",
    requestId: randomUUID(),
  });
  assert(round.status === "ok");
  const address = { workspaceSlug, publicId: round.publicId };
  const preview = await readRoundClosure(db, actor, address);
  assert(preview.status === "ok");

  await expect(
    endRound(
      db,
      actor,
      { ...address, expectedToken: preview.summary.token },
      {
        readFacts: async (locked, context) => ({
          ...(await readLockedRoundClosureFacts(locked, context)),
          casesWithOutstandingReviews: [application.publicId],
        }),
        closeReviews: closeReviewsForRoundClosure,
      },
    ),
  ).rejects.toThrow("Application does not belong to the locked round");

  expect(await readRoundClosure(db, actor, address)).toEqual(preview);
  const page = await getFundingApplicationPage(db, actor, application);
  expect(page?.application.reviews.requests).toMatchObject([{ status: "outstanding" }]);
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
          readFacts: readLockedRoundClosureFacts,
          closeReviews: closeReviewsForRoundClosure,
        },
      ),
  );
  expect(result).toEqual({ status: "conflict" });
  expect((await closure.preview()).endedAt).toBeNull();
});

it("refuses a prepared closure with an undecided application or an outstanding review", async ({
  db,
  rounds,
  closure,
}) => {
  const soon = new Date(Date.now() + 3_600_000);
  const application = await rounds.createApplication("Prepared grant");
  await rounds.recommendApplication(application, "3000");

  await expect(closure.endPrepared(soon)).rejects.toThrow("unsettled applications");

  expect(
    await recordCommitteeDecision(db, actor, {
      ...application,
      expectedRevision: 0,
      decision: decisionOf({ outcome: "Decline", amount: { minorUnits: "0", currency: "EUR" } }),
    }),
  ).toMatchObject({ status: "ok" });
  await requestReview(db, application);

  await expect(closure.endPrepared(soon)).rejects.toThrow("outstanding reviews");
  expect((await closure.preview()).endedAt).toBeNull();
});

it("refuses a prepared closure before the newest decision, and once the round has ended", async ({
  db,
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

  await expect(closure.endPrepared(new Date(Date.now() - 86_400_000))).rejects.toThrow(
    "cannot end before its latest decision",
  );
  const endedAt = new Date(Date.now() + 3_600_000);
  await closure.endPrepared(endedAt);
  expect(await closure.preview()).toMatchObject({
    endedAt: endedAt.toISOString(),
    endedBy: "Dana Reed",
    declined: 1,
  });

  await expect(closure.endPrepared(new Date(Date.now() + 7_200_000))).rejects.toThrow(
    "already ended",
  );
});

it("refuses a prepared closure before the latest condition confirmation", async ({
  db,
  rounds,
  closure,
}) => {
  const application = await rounds.createApplication("Conditional grant");
  await rounds.recommendApplication(application, "3000");
  expect(
    await recordCommitteeDecision(db, actor, {
      ...application,
      expectedRevision: 0,
      decision: decisionOf({
        outcome: "Fund with conditions",
        conditions: "Receive permit",
      }),
    }),
  ).toMatchObject({ status: "ok" });
  await db.transaction((tx) =>
    confirmPreparedConditions(tx, {
      organizationId: "alder",
      caseId: application.publicId,
      actorUserId: actor.userId,
      confirmedAt: new Date(Date.now() + 7_200_000),
    }),
  );

  await expect(closure.endPrepared(new Date(Date.now() + 3_600_000))).rejects.toThrow(
    "cannot end before its latest decision or confirmation",
  );
});
