import { randomUUID } from "node:crypto";

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { assert, vi } from "vite-plus/test";

import { materialVersionSchema, type IntakeContent } from "@merit/applications/domain";
import { createFundingApplication, editFundingApplication } from "@merit/applications/server";
import { noApplicationWork } from "@merit/applications/testing";
import { withDatabase, type DatabaseRunner } from "@merit/db";
import type { Actor } from "@merit/identity";
import { fromMinorUnits } from "@merit/money";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import type { AiReviewer, AiReviewerRequest } from "@merit/reviews/domain";
import { createReviewService, executeAiReviewRun } from "@merit/reviews/server";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { createFundingRound, editFundingRound } from "@merit/rounds/server";

import { reviewerTest } from "./reviewer-test";

export const questionId = "9841b190-2a06-5fe1-a7af-5e5b534662c5";

export const reviewCriteria = () => [
  {
    id: "6ab5c8b6-9ad8-5941-b120-30092274597f",
    title: "Community benefit",
    description: "Who gains",
  },
  { id: "dc1f55ac-e713-51a8-8d91-f27f1c3d9959", title: "Feasibility", description: "" },
];

/** `count` distinct criteria, for a round at the most criteria it can hold. */
export const manyCriteria = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    title: `Criterion ${index + 1}`,
    description: "",
  }));

/** A reply that verifies against whatever the model was sent. */
export const validReply = ({ input }: AiReviewerRequest) => ({
  criteria: (input.criteria.length > 0 ? input.criteria.map(({ id }) => id) : [null]).map(
    (criterionId) => ({
      criterionId,
      claims: [
        {
          text: "The workshops use a free venue.",
          citations: [
            {
              source: questionId,
              part: "response",
              quote: "Repair workshops with a free venue",
            },
          ],
        },
      ],
      gaps: ["No participant numbers."],
      strengths: [],
      weaknesses: [],
      concerns: [],
    }),
  ),
  questions: ["How many people will attend?"],
  reasoning: "A practical plan that needs participant numbers.",
  position: "Fund",
  amount: { minorUnits: "1800000", currency: "EUR" },
});

/** A provider stand-in that records each request it receives. */
export const stub = (review: (request: AiReviewerRequest) => unknown = validReply) => {
  const calls: AiReviewerRequest[] = [];
  const reviewer: AiReviewer = {
    provider: "Test provider",
    model: "test-model",
    review: vi.fn(async (request: AiReviewerRequest) => {
      calls.push(request);
      return review(request);
    }),
  };
  return { reviewer, calls };
};

const version = <T>(schema: { parse: (value: number) => T }, value: number | undefined) =>
  value === undefined ? undefined : schema.parse(value);

const noRoundCommitments = async () => fromMinorUnits(0n);

/** AI review scenarios: a consenting workspace, a round with criteria, one application, a manager and a reviewer. */
export const aiReviewTest = reviewerTest.extend(
  "aiReviewSetup",
  async ({ db, database, runtimeUrl }) =>
    async ({
      withCriteria = true,
      roundCriteria = reviewCriteria(),
      answers = [{ questionId, question: "Plan", response: "Repair workshops with a free venue." }],
    }: {
      withCriteria?: boolean;
      /** The round's criteria, when it has any. */
      roundCriteria?: ReturnType<typeof reviewCriteria>;
      /** The submitted answers; none reviews an application that has submitted nothing. */
      answers?: { questionId: string; question: string; response: string }[];
    } = {}) => {
      const round = await createFundingRound(db, actor, {
        workspaceSlug,
        requestId: randomUUID(),
        title: "AI review round",
      });
      assert(round.status === "ok");
      if (withCriteria) {
        const edited = await editFundingRound(
          db,
          actor,
          {
            workspaceSlug,
            publicId: round.publicId,
            expectedRevision: 0,
            change: { section: "criteria", criteria: roundCriteria },
          },
          noRoundCommitments,
        );
        assert(edited.status === "ok");
      }
      const application = await createFundingApplication(db, actor, {
        workspaceSlug,
        publicId: round.publicId,
        requestId: randomUUID(),
        title: "Workshop Saturdays",
        applicant: "Repair Collective",
        requested: "18000",
        answers,
      });
      assert(application.status === "ok");
      await database.client.query(
        "INSERT INTO assistant_consents (organization_id, granted_by) VALUES ('alder', 'dana')",
      );
      await database.client.query(
        "INSERT INTO app_users (id, name, clerk_user_id) VALUES ('rita','Rita Reviewer','seed_rita')",
      );
      await database.client.query(
        "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('alder', 'rita', 'rita@example.test', 'reviewer')",
      );

      const address = { workspaceSlug, publicId: application.publicId };

      const runtime = <T>(operation: (db: NodePgDatabase) => Promise<T>) =>
        withDatabase(runtimeUrl, operation);

      const run = async (
        reviewer: AiReviewer | undefined,
        options: {
          as?: Actor;
          onSaved?: () => void;
          runId?: string;
          publicId?: string;
          runner?: DatabaseRunner;
          signal?: AbortSignal;
          /** The versions a caller showed a person before asking for the run. */
          expected?: { applicationVersion?: number; criteriaVersion?: number };
        } = {},
      ) => {
        const database = options.runner ?? runtime;
        const as = options.as ?? actor;
        const request = {
          ...address,
          publicId: options.publicId ?? address.publicId,
          runId: options.runId ?? randomUUID(),
          expectedApplicationVersion: version(
            materialVersionSchema,
            options.expected?.applicationVersion,
          ),
          expectedCriteriaVersion: version(
            criteriaVersionSchema,
            options.expected?.criteriaVersion,
          ),
        };
        // Drive the same acceptance, worker and observation as the deployed feature.
        const service = createReviewService({
          database,
          reviewer,
          startReviewWork: (work) =>
            executeAiReviewRun(
              database,
              work,
              { reviewer, onSaved: options.onSaved },
              options.signal,
            ),
        });
        const accepted = await service.startAiReviewRun(as, request);
        if (accepted.status !== "ok") {
          return accepted;
        }
        const current = await service.getAiReviewRun(as, {
          workspaceSlug,
          publicId: request.publicId,
          runId: request.runId,
        });
        if (current.status !== "ok") {
          return current;
        }
        return current.run.state === "saved"
          ? { status: "ok" as const, review: current.run.review }
          : { status: current.run.state };
      };

      const rows = async () =>
        Number(
          (await database.client.query<{ count: string }>("SELECT count(*) FROM ai_reviews"))
            .rows[0]?.count,
        );

      const applicationState = async () => {
        const { rows: found } = await database.client.query<{
          revision: number;
          material_version: number;
        }>("SELECT revision, material_version FROM application_cases WHERE id = $1", [
          address.publicId,
        ]);
        assert(found[0]);
        return { revision: found[0].revision, version: found[0].material_version };
      };

      const edit = async (change: Parameters<typeof editFundingApplication>[2]["change"]) =>
        editFundingApplication(
          db,
          actor,
          { ...address, expectedRevision: (await applicationState()).revision, change },
          noApplicationWork,
        );

      const revise = async (
        content: Partial<IntakeContent> = { title: "Workshop Sundays" },
        reason = "Fix the title",
      ) => {
        assert((await edit({ action: "start_revision", kind: "correction" })).status === "ok");
        assert(
          (await edit({ action: "save_revision", draft: { kind: "correction", reason, content } }))
            .status === "ok",
        );
        assert((await edit({ action: "publish_revision" })).status === "ok");
      };

      return { round, address, runtime, run, rows, edit, revise, applicationState };
    },
);
