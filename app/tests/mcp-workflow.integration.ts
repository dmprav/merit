import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { roundCommitments } from "@merit/decisions/server/integrations";
import { getFundingApplicationPage, getFundingRoundPage } from "@merit/grantmaking/server";
import { encodeMoney, fromMinorUnits } from "@merit/money";
import { actor } from "@merit/organizations/testing/workspace";
import { editFundingRound } from "@merit/rounds/server";

import { transportTest as it } from "./fixtures/transport-test";

it("completes grant work through MCP with shared web state, safe retries, and verified provenance", async ({
  db,
  database,
  rounds: { pageInput },
  transport: { callMcp },
}) => {
  const invoke = (name: string, args: Record<string, unknown>) => callMcp(actor.userId, args, name);

  const saved = async (name: string, args: Record<string, unknown>) => {
    const result = await invoke(name, args);

    expect(result.isError, JSON.stringify(result)).toBe(false);

    return result.structuredContent as Record<string, unknown>;
  };

  expect((await saved("list_workspaces", {})).workspaces).toMatchObject([{ slug: "alder" }]);
  expect((await saved("list_funding_rounds", { workspaceSlug: "alder" })).rounds).toMatchObject([
    { roundId: pageInput.publicId },
  ]);

  const creation = {
    workspaceSlug: "alder",
    requestId: randomUUID(),
    title: "MCP parity",
    budget: "1000.50",
  };
  const created = await saved("create_funding_round", creation);

  expect(await saved("create_funding_round", creation)).toEqual(created);

  const address = { workspaceSlug: "alder", roundId: String(created.roundId) };
  const webAddress = { workspaceSlug: "alder", publicId: address.roundId };
  await saved("edit_funding_round", {
    ...address,
    expectedPreparationRevision: 0,
    change: { section: "budget", amount: "2000.50", reason: "Additional funding" },
  });
  const webRound = (await getFundingRoundPage(db, actor, { ...webAddress, kind: "round" }))!;

  expect(encodeMoney(webRound.round.budget!)).toEqual({ minorUnits: "200050", currency: "EUR" });
  expect(webRound.preparation.budgetHistory[0]).toMatchObject({
    actor: "Dana Reed",
    provenance: { interface: "mcp", clientId: "integration-client" },
  });

  const application = await saved("create_application", {
    ...address,
    requestId: randomUUID(),
    title: "Neighbourhood meals",
    applicant: "Neighbours",
    requested: "500",
    answers: [
      {
        questionId: "f301188e-917d-5368-9a3b-889052b56073",
        question: "Purpose",
        response: "Weekly shared meals",
      },
    ],
  });
  const applicationAddress = {
    workspaceSlug: "alder",
    applicationId: String(application.applicationId),
  };
  const webApplicationAddress = {
    workspaceSlug: "alder",
    publicId: applicationAddress.applicationId,
  };
  const contactId = randomUUID();
  await saved("create_contact", {
    workspaceSlug: "alder",
    contactId,
    details: { name: "Sam", email: "sam@example.test", affiliation: "" },
  });
  const contacts = await saved("list_contacts", { workspaceSlug: "alder" });

  expect(contacts.contacts).toEqual(
    expect.arrayContaining([expect.objectContaining({ contactId })]),
  );
  await saved("select_application_contact", {
    ...applicationAddress,
    expectedIntakeRevision: 0,
    contactId,
  });
  await saved("mark_application_ready", {
    ...applicationAddress,
    expectedIntakeRevision: 1,
  });
  let page = (await getFundingApplicationPage(db, actor, webApplicationAddress))!;
  const requestId = randomUUID();
  const reviewRequest = {
    ...applicationAddress,
    expectedReviewRevision: 0,
    expectedApplicationVersion: page.application.version,
    expectedCriteriaVersion: page.round.criteriaVersion,
    id: requestId,
    contactId,
    replacesId: null,
  };
  await saved("request_review", reviewRequest);
  await saved("request_review", reviewRequest);
  await saved("record_assessment", {
    ...applicationAddress,
    expectedApplicationVersion: page.application.version,
    expectedCriteriaVersion: page.round.criteriaVersion,
    expectedReviewRevision: 1,
    id: randomUUID(),
    contactId,
    requestId,
    previousId: null,
    content: {
      applicationVersion: page.application.version,
      criteriaVersion: page.round.criteriaVersion,
      date: "2026-11-09",
      position: "Fund",
      amount: encodeMoney(fromMinorUnits(40000n)),
      reasoning: "Clear local benefit",
      observations: [],
    },
  });
  page = (await getFundingApplicationPage(db, actor, webApplicationAddress))!;

  expect(page.application.reviews.requests).toHaveLength(1);
  expect(
    (
      page.application.reviews.assessments[0] ??
      assert.fail("Expected page.application.reviews.assessments[0]")
    ).versions[0]?.recorder,
  ).toMatchObject({
    userId: "dana",
    provenance: { interface: "mcp", clientId: "integration-client" },
  });

  await saved("save_recommendation", {
    ...applicationAddress,
    expectedRecommendationRevision: page.recommendationVersion,
    expectedApplicationVersion: page.application.version,
    recommendation: {
      position: "Fund",
      allocation: { minorUnits: "40000", currency: "EUR" },
      reasoning: "Support the shared meals",
    },
  });
  page = (await getFundingApplicationPage(db, actor, webApplicationAddress))!;

  expect(page.application.managerRecommendation!.author).toMatchObject({
    name: "Dana Reed",
    provenance: { interface: "mcp", clientId: "integration-client" },
  });

  await saved("start_application_revision", {
    ...applicationAddress,
    expectedIntakeRevision: page.intake.revision,
    kind: "correction",
  });
  const mcpApplication = await saved("get_application", applicationAddress);

  expect(mcpApplication.application).toMatchObject({ hasWorkingRevision: true });
  const working = await saved("get_application_content", {
    ...applicationAddress,
    section: "working_revision",
  });
  expect(JSON.parse(String(working.content))).toMatchObject({ kind: "correction" });
  const history = await saved("list_application_history", {
    ...applicationAddress,
    history: "intake",
  });
  expect(history.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: "application_working_revision.started" }),
    ]),
  );
  const refreshed = (await getFundingApplicationPage(db, actor, webApplicationAddress))!;
  expect(mcpApplication.application).toMatchObject({
    applicationVersion: refreshed.application.version,
    intakeRevision: refreshed.intake.revision,
    recommendationRevision: refreshed.recommendationVersion,
  });
  const mcpRound = await saved("get_funding_round", address);
  expect(mcpRound).toMatchObject({
    round: { totals: { proposed: { minorUnits: "40000", currency: "EUR" } } },
    url: `http://localhost:3000/app/alder/rounds/${address.roundId}`,
  });

  const audit = await database.client.query(
    "SELECT provenance_interface, provenance_client_id FROM recommendation_versions WHERE case_id=$1",
    [applicationAddress.applicationId],
  );

  expect(audit.rows).toEqual([
    { provenance_interface: "mcp", provenance_client_id: "integration-client" },
  ]);
  const mcpProvenance = { interface: "mcp", clientId: "integration-client" };
  expect(
    (
      await database.client.query(
        "SELECT actor_user_id, provenance, action, target_type, target_revision FROM audit_events WHERE target_id=$1 ORDER BY action",
        [applicationAddress.applicationId],
      )
    ).rows,
  ).toEqual([
    {
      actor_user_id: "dana",
      provenance: mcpProvenance,
      action: "application.contact_changed",
      target_type: "application",
      target_revision: 1,
    },
    {
      actor_user_id: "dana",
      provenance: mcpProvenance,
      action: "application.created",
      target_type: "application",
      target_revision: 0,
    },
    {
      actor_user_id: "dana",
      provenance: mcpProvenance,
      action: "application.marked_ready",
      target_type: "application",
      target_revision: 2,
    },
    {
      actor_user_id: "dana",
      provenance: mcpProvenance,
      action: "application_working_revision.started",
      target_type: "application",
      target_revision: 3,
    },
    {
      actor_user_id: "dana",
      provenance: mcpProvenance,
      action: "recommendation.recorded",
      target_type: "recommendation",
      target_revision: 1,
    },
  ]);

  // The same events, newest first, are what a program manager catches up on.
  const activity = await saved("list_workspace_activity", { workspaceSlug: "alder" });
  expect(activity.nextPage).toBeNull();
  expect(activity.entries).toMatchObject([
    { action: "application_working_revision.started" },
    {
      action: "recommendation.recorded",
      actor: "Dana Reed",
      provenance: mcpProvenance,
      record: {
        kind: "application",
        id: applicationAddress.applicationId,
        url: `http://localhost:3000/app/alder/applications/${applicationAddress.applicationId}`,
      },
    },
    { action: "assessment.recorded", provenance: mcpProvenance },
    { action: "review_request.created", provenance: mcpProvenance },
    { action: "application.marked_ready" },
    { action: "application.contact_changed" },
    { action: "application.created" },
    { action: "round.budget_changed", record: { kind: "round", id: address.roundId } },
    { action: "round.created", record: { kind: "round", id: address.roundId } },
    { action: "round.created", record: { kind: "round", id: pageInput.publicId } },
  ]);

  await database.client.query("DELETE FROM memberships WHERE user_id='dana'");

  expect((await invoke("get_application", applicationAddress)).structuredContent).toEqual({
    status: "not_found",
  });
  expect(
    (
      await invoke("edit_funding_round", {
        ...address,
        expectedPreparationRevision: 1,
        change: { section: "budget", amount: "3000", reason: "Revoked user" },
      })
    ).structuredContent,
  ).toEqual({ status: "not_found" });
});

it("rejects a round edit using a stale preparation revision without changing the round", async ({
  db,
  rounds: { pageInput },
  transport: { callMcp },
}) => {
  const read = async () => (await getFundingRoundPage(db, actor, { ...pageInput, kind: "round" }))!;

  const colleague = await editFundingRound(
    db,
    actor,
    {
      workspaceSlug: "alder",
      publicId: pageInput.publicId,
      expectedRevision: (await read()).preparation.revision,
      change: { section: "budget", amount: "1000", reason: "A colleague's envelope" },
    },
    roundCommitments,
  );
  assert(colleague.status === "ok", "Could not prepare the colleague's round edit");
  const before = await read();

  expect(
    (
      await callMcp(
        actor.userId,
        {
          workspaceSlug: "alder",
          roundId: pageInput.publicId,
          expectedPreparationRevision: before.preparation.revision - 1,
          change: { section: "budget", amount: "1", reason: "Stale" },
        },
        "edit_funding_round",
      )
    ).structuredContent,
  ).toEqual({ status: "conflict" });
  expect(await read()).toEqual(before);
});

it("records, amends, and budget-checks a committee decision through MCP", async ({
  db,
  rounds,
  transport: { callMcp },
}) => {
  const application = await rounds.createApplication("Community garden");
  const address = { workspaceSlug: "alder", applicationId: application.publicId };

  const invoke = async (name: string, args: Record<string, unknown>) =>
    (await callMcp(actor.userId, args, name)).structuredContent as Record<string, unknown>;

  const read = async () =>
    (await getFundingApplicationPage(db, actor, application))!.decision.versions;

  await invoke("mark_application_ready", { ...address, expectedIntakeRevision: 0 });
  const decision = {
    ...address,
    outcome: "Fund",
    amount: { minorUnits: "6000", currency: "EUR" },
    reason: "Meets the round's priorities.",
    decidedBy: "Funding committee",
    decisionDate: new Date().toISOString().slice(0, 10),
  };

  const recorded = await invoke("record_committee_decision", {
    ...decision,
    expectedDecisionRevision: 0,
  });
  expect(recorded).toMatchObject({
    status: "ok",
    recorded: true,
    applicationId: address.applicationId,
  });
  expect((await read())[0]?.decision.recorder).toMatchObject({
    userId: "dana",
    provenance: { interface: "mcp", clientId: "integration-client" },
  });

  // A change to an existing decision needs its explanation.
  const amendment = { ...decision, amount: { minorUnits: "5000", currency: "EUR" } };
  expect(
    await invoke("record_committee_decision", { ...amendment, expectedDecisionRevision: 1 }),
  ).toMatchObject({ status: "invalid", error: "change_explanation_required" });
  expect(await read()).toHaveLength(1);

  const amended = await invoke("record_committee_decision", {
    ...amendment,
    changeExplanation: "Reduced after the budget review.",
    expectedDecisionRevision: 1,
  });
  expect(amended).toMatchObject({ status: "ok", recorded: true });
  expect(await read()).toMatchObject([
    { revision: 2, decision: { changeExplanation: "Reduced after the budget review." } },
    { revision: 1 },
  ]);

  // The round's €100.00 budget cannot cover a €120.00 commitment.
  expect(
    await invoke("record_committee_decision", {
      ...decision,
      amount: { minorUnits: "12000", currency: "EUR" },
      changeExplanation: "Raised.",
      expectedDecisionRevision: 2,
    }),
  ).toMatchObject({
    status: "invalid",
    error: "commitment_exceeds_budget",
    budget: { minorUnits: "10000" },
    excess: { minorUnits: "2000" },
  });
  expect(await read()).toHaveLength(2);
});
