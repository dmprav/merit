import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import {
  applicationPdfUploadAccess,
  createFundingApplication,
  editFundingApplication,
  selectApplicationContact,
} from "@merit/applications/server";
import { roundHasApplications } from "@merit/applications/server/integrations";
import type { Database } from "@merit/db";
import { recordCommitteeDecision } from "@merit/decisions/server";
import { decisionOf } from "@merit/decisions/testing";
import { actor } from "@merit/organizations/testing/workspace";
import { saveFundingRecommendation } from "@merit/recommendations/server";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { saveApplicationReview } from "@merit/reviews/server";
import {
  closeReviewsForRoundClosure,
  isCurrentAssessment,
} from "@merit/reviews/server/integrations";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import {
  createFundingRound,
  deleteFundingRound,
  editFundingRound,
  endRound,
} from "@merit/rounds/server";

import {
  readRoundClosure,
  readLockedRoundClosureFacts,
  getFundingApplicationPage,
} from "../src/server";
import { applicationWork, roundCommitments } from "./application-work";
import { roundTest as it } from "./round-test";

const ended = { status: "invalid", error: "round_ended" };

const end = async (
  db: Database,
  { workspaceSlug, publicId }: { workspaceSlug: string; publicId: string },
) => {
  const preview = await readRoundClosure(db, actor, { workspaceSlug, publicId });
  assert(preview.status === "ok");
  return endRound(
    db,
    actor,
    { workspaceSlug, publicId, expectedToken: preview.summary.token },
    {
      readFacts: readLockedRoundClosureFacts,
      closeReviews: closeReviewsForRoundClosure,
    },
  );
};

it("rechecks a queued application creation when the round ends and keeps other rounds writable", async ({
  db,
  locks,
  rounds,
}) => {
  const { workspaceSlug, publicId } = rounds.pageInput;
  const input = { workspaceSlug, publicId, requestId: randomUUID(), title: "Late application" };
  expect(
    await locks.race(
      (tx) => end(tx, rounds.pageInput),
      (second) => createFundingApplication(second, actor, input),
    ),
  ).toEqual(ended);
  expect(
    await deleteFundingRound(
      db,
      actor,
      { workspaceSlug, publicId, expectedRevision: 0 },
      roundHasApplications,
    ),
  ).toEqual(ended);
  const sibling = await createFundingRound(db, actor, {
    workspaceSlug,
    requestId: randomUUID(),
    title: "Next round",
  });
  assert(sibling.status === "ok");
  expect(
    await createFundingApplication(db, actor, { ...input, publicId: sibling.publicId }),
  ).toMatchObject({ status: "ok" });
});

it("freezes grant work, including uploads, and keeps the original case and decision readable", async ({
  db,
  rounds,
}) => {
  const { workspaceSlug, publicId } = rounds.pageInput;
  const address = await rounds.createApplication("Community garden");
  const decision = decisionOf({ outcome: "Decline", amount: { currency: "EUR", minorUnits: "0" } });
  expect(
    await recordCommitteeDecision(db, actor, { ...address, expectedRevision: 0, decision }),
  ).toMatchObject({ status: "ok" });
  expect(await end(db, rounds.pageInput)).toMatchObject({ status: "ok" });

  expect(
    await editFundingRound(
      db,
      actor,
      { workspaceSlug, publicId, change: { section: "details", title: "New title" } },
      roundCommitments,
    ),
  ).toEqual(ended);
  expect(
    await editFundingApplication(
      db,
      actor,
      { ...address, expectedRevision: 0, change: { action: "mark_ready" } },
      applicationWork,
    ),
  ).toEqual(ended);
  expect(await selectApplicationContact(db, actor, { ...address, contactId: null })).toEqual(ended);
  expect(
    await recordCommitteeDecision(db, actor, {
      ...address,
      expectedRevision: 1,
      decision: decisionOf({ changeExplanation: "Amended" }),
    }),
  ).toEqual(ended);
  expect(
    await saveFundingRecommendation(
      db,
      actor,
      {
        ...address,
        expectedApplicationVersion: 1,
        expectedRevision: 0,
        recommendation: {
          position: "Defer",
          reasoning: "Another meeting.",
          allocation: { currency: "EUR", minorUnits: "0" },
        },
      },
      isCurrentAssessment,
    ),
  ).toEqual(ended);
  expect(
    await saveApplicationReview(db, actor, {
      ...address,
      expectedRevision: reviewRevisionSchema.parse(0),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: { action: "request", id: randomUUID(), contactId: randomUUID(), replacesId: null },
    }),
  ).toEqual(ended);
  expect(
    await applicationPdfUploadAccess(db, actor, { workspaceSlug, roundId: publicId }),
  ).toBeNull();
  expect(
    await applicationPdfUploadAccess(db, actor, { workspaceSlug, applicationId: address.publicId }),
  ).toBeNull();

  const page = await getFundingApplicationPage(db, actor, address);
  expect(page?.application.title).toBe("Community garden");
  expect(page?.decision.versions).toHaveLength(1);
  expect(page?.aiReviewAvailability).toBe("round_ended");
});
