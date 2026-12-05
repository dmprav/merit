import type { IntakeState } from "@merit/applications/api";
import { workingRevisionSchema, materialVersionSchema } from "@merit/applications/domain";
import type { Database } from "@merit/db";
import { decisionUsage } from "@merit/decisions/domain";
import type { Actor } from "@merit/identity";
import { fromMinorUnits } from "@merit/money";
import { workspaceSlugSchema } from "@merit/organizations/api";
import { readWorkspace } from "@merit/organizations/transactions";
import {
  aiReviewAvailability,
  aiReviewEntry,
  reviewProgress,
  type AiReviewer,
} from "@merit/reviews/domain";
import type { PreparationState } from "@merit/rounds/api";
import { decodeRound } from "@merit/rounds/domain";
import { readManagerCandidates, readRoundBudgetHistory } from "@merit/rounds/readers";

import {
  applicationRequestSchema,
  type ApplicationRequest,
  publicRoundRequestSchema,
  type PublicRoundRequest,
  decodeRoundSummary,
} from "../../api/queries";
import { decodeApplicationContext } from "../../api/queries/application-detail";
import { applicationView } from "../../api/queries/round-view";
import { decodeApplication } from "../../domain/encoding";
import { roundBalances } from "../../domain/summaries";
import {
  readApplicationDetail,
  readPublicRound,
  listRoundSummaries,
} from "../persistence/queries/pages";
import { readRoundPageTotals } from "../persistence/queries/round-totals";
import { readApplicationHistory, readWorkingRevisionStart } from "./history-records";
import { grantReadOr } from "./read";

export const listFundingRounds = async (db: Database, actor: Actor, workspaceSlug: string) => {
  return readWorkspace(db, actor.userId, workspaceSlug, async (tx) => {
    const parsed = workspaceSlugSchema.safeParse(workspaceSlug);
    if (!parsed.success) {
      return { status: "not_found" } as const;
    }
    const rows = await listRoundSummaries(tx, actor.userId, parsed.data);
    if (!rows[0]) {
      return { status: "not_found" } as const;
    }
    if (!rows[0].canWorkOnGrants) {
      return { status: "forbidden" } as const;
    }
    return {
      status: "ok",
      rounds: rows.filter((row) => row.publicId !== null).map(decodeRoundSummary),
    } as const;
  });
};

// Browser page composition includes routing and editing context; bounded task reads live in reading.ts.
export const getFundingRoundPage = async (
  db: Database,
  actor: Actor,
  input: PublicRoundRequest,
) => {
  return grantReadOr(db, actor, input, {
    schema: publicRoundRequestSchema,
    run: async (tx, request) => {
      const row = await readPublicRound(tx, actor.userId, request);
      if (!row) {
        return null;
      }

      const properties = decodeRound(row.snapshot);
      const totals = await readRoundPageTotals(tx, row.organizationId, properties);
      const proposed = fromMinorUnits(BigInt(totals.proposed));
      const committed = fromMinorUnits(BigInt(totals.committed));
      const round = {
        ...properties,
        applicationCount: totals.applicationCount,
        criteriaImpact: totals.criteriaImpact,
        totals: {
          requested: fromMinorUnits(BigInt(totals.requested)),
          ...roundBalances(properties.budget, proposed, committed),
          unknownRequests: totals.unknownRequests,
          withdrawnApplications: totals.withdrawnApplications,
          reviews: { ...totals.reviews, ...reviewProgress(totals.reviews) },
        },
      };
      const [managers, history] = await Promise.all([
        readManagerCandidates(tx, row.organizationId),
        readRoundBudgetHistory(tx, row.organizationId, round.id),
      ]);

      return {
        round,
        workspaceSlug: row.workspaceSlug,
        preparation: {
          revision: row.revision,
          managers,
          budgetHistory: history.entries,
        } satisfies PreparationState,
      };
    },
    onInvalid: () => null,
  });
};

/** Program managers read AI reviews with the page; the provider's identity is a server fact. */
export const getFundingApplicationPage = async (
  db: Database,
  actor: Actor,
  input: ApplicationRequest,
  aiReviewProvider: Pick<AiReviewer, "provider" | "model"> | null = null,
) => {
  return grantReadOr(db, actor, input, {
    schema: applicationRequestSchema,
    run: async (tx, request) => {
      const row = await readApplicationDetail(tx, actor.userId, request);
      if (!row) {
        return null;
      }

      const [history, workingRevisionStart] = await Promise.all([
        readApplicationHistory(tx, row.organizationId, row.publicId),
        row.workingRevision
          ? readWorkingRevisionStart(tx, row.organizationId, row.publicId)
          : undefined,
      ]);
      const round = decodeApplicationContext(
        row.round,
        row.allocations,
        row.commitments,
        row.withdrawnApplications,
      );
      const application = applicationView(
        decodeApplication(row.application),
        round.criteria,
        round.criteriaVersion,
      );

      return {
        intake: {
          materialVersions: row.materialVersions.map((version) =>
            materialVersionSchema.parse(version),
          ),
          revision: row.intakeRevision,
          workingRevisionStart,
          workingRevision:
            row.workingRevision === null ? null : workingRevisionSchema.parse(row.workingRevision),
          history: history.entries,
          decisions: decisionUsage(row.decision.versions[0]?.decision.outcome),
        } satisfies IntakeState,
        application,
        round,
        workspaceSlug: row.workspaceSlug,
        recommendationVersion: row.recommendationVersion,
        activeAiReviewRuns: row.activeAiReviewRuns,
        latestReviewOutcome: row.latestReviewOutcome,
        aiReviews: row.aiReviews.map((record) =>
          aiReviewEntry(record, {
            applicationVersion: application.version,
            criteriaVersion: round.criteriaVersion,
            criteria: round.criteria,
          }),
        ),
        aiReviewAvailability: aiReviewAvailability({
          roundEnded: Boolean(round.endedAt),
          workspaceKind: row.workspaceKind,
          withdrawn: application.withdrawal !== undefined,
          providerConfigured: aiReviewProvider !== null,
          consent: row.aiConsent,
        }),
        aiReviewProvider: aiReviewProvider && {
          provider: aiReviewProvider.provider,
          model: aiReviewProvider.model,
        },
        decision: row.decision,
      };
    },
    onInvalid: () => null,
  });
};
