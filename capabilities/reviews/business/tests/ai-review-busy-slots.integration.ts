import { randomUUID } from "node:crypto";

import { expect } from "vite-plus/test";

import { providerAdmissionLimits } from "@merit/organizations/domain";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { createReviewService, executeAiReviewRun } from "@merit/reviews/server";

import { aiReviewTest as it, stub } from "./ai-review-test";

// Two calls already in flight (two other reviews, or two members' assistant steps) leave the
// hourly and daily budget nearly untouched. The assistant waits for a slot in that case; a
// manager's AI review request should not be refused as "reached its Merit AI limit".
it("accepts an AI review while the workspace's in-flight slots are busy but its budget is not spent", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  await database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at)
     select 'alder', 'dana', 'assistant_step', statement_timestamp()
     from generate_series(1, $1)`,
    [providerAdmissionLimits.inFlight],
  );
  const queued: unknown[] = [];
  const service = createReviewService({
    database: runtime,
    reviewer: stub().reviewer,
    startReviewWork: async (work) => {
      queued.push(work);
    },
  });

  const accepted = await service.startAiReviewRun(actor, {
    ...address,
    workspaceSlug,
    runId: randomUUID(),
  });

  expect(accepted).not.toEqual({ status: "not_available", availability: "rate_limited" });
  expect(accepted.status).toBe("ok");
  expect(queued).toHaveLength(1);
});

it("does not fail a queued AI review because two other calls are in flight when its worker claims it", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const provider = stub();
  const queued: Parameters<typeof executeAiReviewRun>[1][] = [];
  const service = createReviewService({
    database: runtime,
    reviewer: provider.reviewer,
    startReviewWork: async (work) => {
      queued.push(work);
    },
  });
  const runId = randomUUID();
  expect((await service.startAiReviewRun(actor, { ...address, workspaceSlug, runId })).status).toBe(
    "ok",
  );
  await database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at)
     select 'alder', 'dana', 'assistant_step', statement_timestamp()
     from generate_series(1, $1)`,
    [providerAdmissionLimits.inFlight],
  );

  await executeAiReviewRun(runtime, queued[0]!, { reviewer: provider.reviewer });

  const current = await service.getAiReviewRun(actor, { ...address, workspaceSlug, runId });
  expect(current.status === "ok" && current.run.state).not.toBe("failed");
});
