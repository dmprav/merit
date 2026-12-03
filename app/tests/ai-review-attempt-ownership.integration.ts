import { randomUUID } from "node:crypto";

import { expect } from "vite-plus/test";

import { prepareProviderAttempt } from "@merit/organizations/server/provider-attempts";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { writeWorkspace } from "@merit/organizations/transactions";
import { createReviewService } from "@merit/reviews/server";
import { aiReviewTest as it, stub } from "@merit/reviews/testing/ai-review";

it("allows only the requesting manager to prepare an attempt for a shared review run", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const { reviewer } = stub();
  const service = createReviewService({ database: runtime, reviewer });
  const runId = randomUUID();
  const request = { ...address, runId };
  await service.startAiReviewRun(actor, request);

  const colleague = { userId: "birch-manager" };
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'program_manager')",
    [workspaceSlug, colleague.userId],
  );
  expect(await service.getAiReviewRun(colleague, request)).toMatchObject({ status: "ok" });

  const prepare = (userId: string) =>
    runtime((db) =>
      writeWorkspace(db, userId, workspaceSlug, (tx) =>
        prepareProviderAttempt(tx, {
          organizationId: "alder",
          feature: "ai_review",
          attemptId: randomUUID(),
          runId,
          requestedModel: reviewer.model,
          provider: "openai",
        }),
      ),
    );

  await expect(prepare(colleague.userId)).rejects.toMatchObject({ cause: { code: "42501" } });
  await prepare(actor.userId);
  expect((await database.client.query("SELECT run_id FROM ai_provider_attempts")).rows).toEqual([
    { run_id: runId },
  ]);
});
