import { randomUUID } from "node:crypto";

import { assert, expect, vi } from "vite-plus/test";

import { getFundingApplicationPage } from "@merit/grantmaking/server";
import { roundTest } from "@merit/grantmaking/testing/rounds";
import { actor } from "@merit/organizations/testing/workspace";
import type { AiReviewer, AiReviewerRequest } from "@merit/reviews/domain";
import { executeAiReviewRun } from "@merit/reviews/server";

import { createTransport } from "./fixtures/transport-test";

const questionId = "0e03fcf9-a422-5c35-9ac4-27be275d2f3e";

const reply = ({ input }: AiReviewerRequest) => ({
  criteria: [
    {
      criterionId: null,
      claims: [
        {
          text: "Activities run weekly.",
          citations: [
            { source: questionId, part: "response", quote: "Weekly community activities" },
          ],
        },
      ],
      gaps: [],
      strengths: [],
      weaknesses: [],
      concerns: [],
    },
  ],
  questions: [`Who attends ${input.application.title}?`],
  reasoning: "Plain and weekly.",
  position: "Fund with a condition",
  amount: { minorUnits: "8000", currency: "EUR" },
});

const it = roundTest.extend("aiReview", async ({ db, database, rounds }, { onCleanup }) => {
  await database.client.query(
    "INSERT INTO assistant_consents (organization_id, granted_by) VALUES ('alder', 'dana')",
  );
  await database.client.query(
    "INSERT INTO app_users (id, name, clerk_user_id) VALUES ('sam','Sam Morgan','sam-account')",
  );
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('alder', 'sam', 'sam@example.test', 'reviewer')",
  );
  const review = vi.fn(async (request: AiReviewerRequest) => reply(request));
  const reviewer: AiReviewer = { provider: "OpenAI", model: "merit-test", review };
  const captureGrantOutcome = vi.fn();
  const transport = createTransport(
    db,
    undefined,
    undefined,
    { captureGrantOutcome, captureMcpToolFinished: vi.fn() },
    reviewer,
  );
  onCleanup(async () => {
    await transport.close();
  });
  const application = await rounds.createApplication("Community project");
  const address = { workspaceSlug: application.workspaceSlug, applicationId: application.publicId };

  const invoke = async (userId: string, name: string, extra: Record<string, unknown> = {}) =>
    (await transport.callMcp(userId, { ...address, ...extra }, name)).structuredContent as Record<
      string,
      unknown
    >;

  const execute = (runId: string) =>
    executeAiReviewRun(
      async (operation) => operation(db),
      { organizationId: "alder", runId },
      {
        reviewer,
        onSaved: (change) => {
          captureGrantOutcome({ event: "ai_review_saved", ...change });
        },
      },
    );

  return { ...transport, execute, review, captureGrantOutcome, application, address, invoke, db };
});

it("runs and reads AI reviews through MCP as the delegated manager", async ({ aiReview: a }) => {
  const runId = randomUUID();
  const accepted = await a.invoke("dana", "run_ai_review", { runId });
  expect(accepted).toEqual({ status: "ok", run: { runId, state: "queued" } });
  expect(a.review).not.toHaveBeenCalled();
  await a.execute(runId);
  const found = await a.mcpOperations.reviews.getAiReviewRun(actor, { ...a.application, runId });
  assert(found.status === "ok" && found.run.state === "saved");
  expect(await a.invoke("dana", "get_ai_review_run", { runId })).toMatchObject({
    run: {
      state: "saved",
      review: {
        provider: "OpenAI",
        model: "merit-test",
        provenance: { interface: "mcp", clientId: "integration-client" },
        runBy: { userId: "dana", name: "Dana Reed" },
        position: "Fund with a condition",
        freshness: "current",
      },
    },
  });
  expect(a.captureGrantOutcome).toHaveBeenCalledExactlyOnceWith({
    event: "ai_review_saved",
    surface: "mcp",
    workspaceKind: "standard",
    workspaceId: "alder",
    applicationId: a.application.publicId,
    prior: "none",
  });

  // The web surface reaches the same operation, with web provenance and its own outcome.
  const webId = randomUUID();
  const webInput = { ...a.application, runId: webId };
  await a.mcpOperations.reviews.startAiReviewRun(actor, webInput);
  await a.execute(webId);
  const web = await a.mcpOperations.reviews.getAiReviewRun(actor, webInput);
  assert(web.status === "ok" && web.run.state === "saved");
  expect(web.run.review.provenance).toEqual({ interface: "web" });
  expect(a.captureGrantOutcome).toHaveBeenLastCalledWith(
    expect.objectContaining({
      event: "ai_review_saved",
      surface: "web",
      applicationId: a.application.publicId,
      prior: "current",
    }),
  );

  const read = await a.invoke("dana", "read_ai_reviews");
  assert(read.status === "ok");
  expect(read).toMatchObject({ applicationVersion: 1 });
  expect((read.aiReviews as { id: string }[]).map(({ id }) => id)).toEqual([
    web.run.review.id,
    found.run.review.id,
  ]);
  const page = await getFundingApplicationPage(a.db, actor, a.application);
  expect(page?.aiReviews.map(({ id }) => id)).toEqual(
    (read.aiReviews as { id: string }[]).map(({ id }) => id),
  );
  expect(page?.application.assessments).toEqual([]);
});

it("refuses a reviewer member the review tools without calling the provider", async ({
  aiReview: a,
}) => {
  const runId = randomUUID();
  const queued = { status: "ok", run: { runId, state: "queued" } };
  expect(await a.invoke("dana", "run_ai_review", { runId })).toEqual(queued);
  expect(await a.invoke("sam", "run_ai_review", { runId: randomUUID() })).toEqual({
    status: "not_found",
  });
  for (const tool of ["get_ai_review_run", "cancel_ai_review_run"]) {
    expect(await a.invoke("sam", tool, { runId })).toEqual({ status: "not_found" });
  }
  expect(await a.invoke("sam", "read_ai_reviews")).toEqual({ status: "not_found" });
  expect(await a.invoke("dana", "get_ai_review_run", { runId })).toEqual(queued);
  expect(a.review).not.toHaveBeenCalled();
  expect(a.captureGrantOutcome).not.toHaveBeenCalled();
});

it("reports the availability reason and a failed run the same way as the web", async ({
  aiReview: a,
  database,
}) => {
  a.review.mockRejectedValueOnce(new Error("provider down"));
  const runId = randomUUID();
  await a.invoke("dana", "run_ai_review", { runId });
  await a.execute(runId);
  expect(await a.invoke("dana", "get_ai_review_run", { runId })).toEqual({
    status: "ok",
    run: { runId, state: "failed" },
  });
  expect((await a.invoke("dana", "read_ai_reviews")).aiReviews).toEqual([]);

  await database.client.query("DELETE FROM assistant_consents");
  expect(await a.invoke("dana", "run_ai_review", { runId: randomUUID() })).toEqual({
    status: "not_available",
    availability: "consent_required",
  });
  expect(a.captureGrantOutcome).not.toHaveBeenCalled();
});

it("attaches retries to the same run before and after execution and cancels an independent run", async ({
  aiReview: a,
}) => {
  const runId = randomUUID();

  const start = () => a.invoke("dana", "run_ai_review", { runId });

  const first = await start();
  const again = await start();
  expect(again).toEqual(first);
  await a.execute(runId);
  expect(await start()).toMatchObject({ status: "ok", run: { runId, state: "saved" } });
  const other = randomUUID();
  await a.invoke("dana", "run_ai_review", { runId: other });
  expect(await a.invoke("dana", "cancel_ai_review_run", { runId: other })).toEqual({
    status: "ok",
    run: { runId: other, state: "cancelled" },
  });
  await a.execute(other);
  expect(a.review).toHaveBeenCalledOnce();
  expect(a.captureGrantOutcome).toHaveBeenCalledOnce();
});

it("sends nothing and reports a conflict when the versions the client showed are out of date", async ({
  aiReview: a,
}) => {
  const outdated = await a.invoke("dana", "run_ai_review", {
    runId: randomUUID(),
    expectedApplicationVersion: 2,
  });
  expect(outdated).toEqual({ status: "conflict" });
  expect(a.review).not.toHaveBeenCalled();
  expect(a.captureGrantOutcome).not.toHaveBeenCalled();

  // Naming the current versions runs; naming none keeps the web's and MCP's current behavior.
  const current = await a.invoke("dana", "run_ai_review", {
    runId: randomUUID(),
    expectedApplicationVersion: 1,
    expectedCriteriaVersion: 1,
  });
  expect(current.status).toBe("ok");
});
