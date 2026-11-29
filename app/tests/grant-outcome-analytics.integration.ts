import { randomUUID } from "node:crypto";

import { assert, expect, vi } from "vite-plus/test";

import { decisionOf } from "@merit/decisions/testing";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { actor } from "@merit/organizations/testing/workspace";

import { createApplicationServices, toolIdentity } from "../src/server/services.server";

const it = roundTest.extend("analytics", async ({ db }) => {
  const captureGrantOutcome = vi.fn();
  const services = createApplicationServices({
    database: (operation) => operation(db),
    identity: toolIdentity,
    analytics: { captureGrantOutcome, captureMcpToolFinished: vi.fn() },
    startOrganizationInvitation: async () => false,
    startReviewerMessage: async () => false,
  });
  return { services, captureGrantOutcome };
});

const webWorkspace = { workspaceKind: "standard", workspaceId: "alder", surface: "web" };

it("counts a web round creation once when its receipt is replayed", async ({
  analytics: { services, captureGrantOutcome },
}) => {
  const { createRound } = services.rounds;
  const request = { workspaceSlug: "alder", title: "Autumn", requestId: randomUUID() };
  const created = await createRound(actor, request);
  assert(created.status === "ok");
  expect(captureGrantOutcome).toHaveBeenCalledExactlyOnceWith({
    ...webWorkspace,
    event: "round_created",
  });

  expect(await createRound(actor, request)).toEqual(created);
  expect(captureGrantOutcome).toHaveBeenCalledTimes(1);
});

it("counts a web application once when its receipt is replayed", async ({
  analytics: { services, captureGrantOutcome },
  rounds,
}) => {
  const { createApplication } = services.applications;
  const request = {
    workspaceSlug: rounds.pageInput.workspaceSlug,
    publicId: rounds.pageInput.publicId,
    title: "Community theatre",
    requestId: randomUUID(),
  };
  const recorded = await createApplication(actor, request);
  assert(recorded.status === "ok");
  expect(captureGrantOutcome).toHaveBeenCalledExactlyOnceWith({
    ...webWorkspace,
    event: "application_recorded",
  });

  expect(await createApplication(actor, request)).toEqual(recorded);
  expect(captureGrantOutcome).toHaveBeenCalledTimes(1);
});

const recommendationTest = it.extend("proposal", async ({ rounds }) => {
  const address = await rounds.createApplication("Community garden");
  await rounds.recommendApplication(address, "3000");
  return {
    ...address,
    expectedRevision: 1,
    expectedApplicationVersion: 1,
    recommendation: {
      position: "Fund" as const,
      allocation: { currency: "EUR" as const, minorUnits: "5000" },
      reasoning: "Expanded access",
    },
  };
});

recommendationTest(
  "ignores a conflicting web recommendation",
  async ({ analytics: { services, captureGrantOutcome }, proposal }) => {
    const result = await services.recommendations.saveRecommendation(actor, {
      ...proposal,
      expectedRevision: 0,
    });
    expect(result).toEqual({ status: "conflict" });
    expect(captureGrantOutcome).not.toHaveBeenCalled();
  },
);

recommendationTest(
  "counts a web recommendation only when its content changes",
  async ({ analytics: { services, captureGrantOutcome }, proposal }) => {
    const { saveRecommendation } = services.recommendations;
    const saved = await saveRecommendation(actor, proposal);
    assert(saved.status === "ok");
    expect(captureGrantOutcome).toHaveBeenCalledExactlyOnceWith({
      ...webWorkspace,
      event: "funding_recommendation_saved",
    });

    const unchanged = await saveRecommendation(actor, {
      ...proposal,
      expectedRevision: saved.recommendationVersion,
    });
    assert(unchanged.status === "ok");
    expect(captureGrantOutcome).toHaveBeenCalledTimes(1);
  },
);

it("counts a web decision once per saved version, not for a no-op or a conflict", async ({
  rounds,
  analytics: { services, captureGrantOutcome },
}) => {
  const address = await rounds.createApplication("Community garden");
  const ready = await services.applications.editApplication(actor, {
    ...address,
    expectedRevision: 0,
    change: { action: "mark_ready" },
  });
  assert(ready.status === "ok");
  const decision = decisionOf();
  const command = { ...address, expectedRevision: 0, decision };
  const { recordDecision } = services.decisions;
  const first = await recordDecision(actor, command);
  assert(first.status === "ok" && first.recorded);
  expect(captureGrantOutcome).toHaveBeenCalledExactlyOnceWith({
    ...webWorkspace,
    event: "committee_decision_recorded",
  });

  // The same content records nothing, and a stale revision is a conflict.
  const unchanged = await recordDecision(actor, { ...command, expectedRevision: 1 });
  assert(unchanged.status === "ok" && !unchanged.recorded);
  expect(await recordDecision(actor, command)).toEqual({ status: "conflict" });
  expect(captureGrantOutcome).toHaveBeenCalledTimes(1);

  const amended = await recordDecision(actor, {
    ...command,
    expectedRevision: 1,
    decision: {
      ...command.decision,
      amount: { currency: "EUR", minorUnits: "4000" },
      changeExplanation: "Reduced after review.",
    },
  });
  assert(amended.status === "ok" && amended.recorded);
  expect(captureGrantOutcome).toHaveBeenCalledTimes(2);
});
