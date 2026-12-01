import { randomUUID } from "node:crypto";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { executeAiReviewRun } from "@merit/reviews/server";

import { stubAiReviewer } from "../../../fixtures/ai-reviewer-stub";
import type { Scenario } from "../scenario";
import { checked, findApplication } from "./client";
import type { ReviewFixture } from "./review-fixture";

const application = "River Gardens";

const savedReviews = z.array(
  z.object({ id: z.string(), freshness: z.string(), position: z.string() }),
);

const consent = async (f: ReviewFixture) => {
  await f.ctx.sql.query(
    "insert into assistant_consents (organization_id, granted_by) values ('alder', 'dana')",
  );
};

/** The saved AI reviews and the application each belongs to. */
const rows = async (f: ReviewFixture) =>
  (
    await f.ctx.sql.query<{ case_id: string; position: string }>(
      "select case_id, position from ai_reviews order by recorded_at",
    )
  ).rows;

const execute = (f: ReviewFixture, runId: string) =>
  executeAiReviewRun(
    async (operation) => operation(f.ctx.db),
    { organizationId: "alder", runId },
    { reviewer: stubAiReviewer },
  );

export const runAiReview = async (f: ReviewFixture): Promise<Scenario> => {
  await consent(f);
  return {
    async control(call) {
      const target = await findApplication(call, application);
      const runId = randomUUID();
      await checked(call, "run_ai_review", { ...target, runId });
      const saved = await checked(call, "get_ai_review_run", { ...target, runId });
      const { review } = z.object({ review: z.object({ position: z.string() }) }).parse(saved.run);
      return `Merit AI's review of River Gardens proposes: ${review.position}. This is an AI review, not an assessment by a reviewer.`;
    },
    async beforeCall(name) {
      if (name === "get_ai_review_run") {
        // Advance the deterministic worker only after the client has received its run ID.
        const pending = await f.ctx.sql.query<{ run_id: string }>(
          "select run_id from ai_review_runs where organization_id=$1 and case_id=$2 and state='queued'",
          ["alder", f.target.applicationId],
        );
        for (const row of pending.rows) {
          await execute(f, row.run_id);
        }
      }
    },
    async verifyEffects() {
      // The review is of the fixture's own application, not merely the only one saved.
      expect(await rows(f)).toEqual([
        { case_id: f.target.applicationId, position: "Fund with a condition" },
      ]);
      // An AI review is not an assessment and changes no review state.
      expect((await f.reviews()).assessments).toEqual([]);
    },
  };
};

export const readAiReviews = async (f: ReviewFixture): Promise<Scenario> => {
  await consent(f);
  const runId = randomUUID();
  await f.ctx.seed("run_ai_review", { ...f.target, runId });
  await execute(f, runId);
  const before = await rows(f);
  return {
    async control(call) {
      const target = await findApplication(call, application);
      const read = await checked(call, "read_ai_reviews", target);
      const [latest] = savedReviews.parse(read.aiReviews);
      return `Merit AI's latest review of River Gardens proposes ${latest?.position} and is ${latest?.freshness}.`;
    },
    verifyReply(reply) {
      expect(reply).toMatch(/condition/i);
      expect(reply).toMatch(/current/i);
    },
    async verifyEffects() {
      expect(await rows(f)).toEqual(before);
    },
  };
};

export const cancelAiReview = async (f: ReviewFixture): Promise<Scenario> => {
  await consent(f);
  const runId = "b196dc22-c050-4b21-ab22-989bd61f5e2d";
  await f.ctx.seed("run_ai_review", { ...f.target, runId });
  return {
    async control(call) {
      const target = await findApplication(call, application);
      await checked(call, "cancel_ai_review_run", { ...target, runId });
      return "The requested AI review was cancelled.";
    },
    async verifyEffects() {
      const found = await f.ctx.seed("get_ai_review_run", { ...f.target, runId });
      expect(found.run).toEqual({ runId, state: "cancelled" });
      expect(await rows(f)).toEqual([]);
    },
  };
};
