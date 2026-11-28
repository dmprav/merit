import { type z } from "zod";

import type { Actor } from "@merit/auth";
import type { Database } from "@merit/db";
import { decodeMoney, encodeMoney, fromMinorUnits } from "@merit/money";
import { compareReviewBasis, reviewCriteriaSchema, reviewFreshness } from "@merit/reviews/domain";
import { readRoundPreparationHistory } from "@merit/rounds/readers";

import { encodeRoundTotals } from "../../api/queries/application-detail";
import {
  reviewListInput,
  reviewSummarySchema,
  contactApplicationListInput,
  contactApplicationSummarySchema,
  roundReadInput,
  applicationReadInput,
  roundListInput,
  applicationListInput,
  roundContentInput,
  applicationContentInput,
  roundHistoryInput,
  applicationHistoryInput,
  roundSummarySchema,
  applicationSummarySchema,
  roundOverviewSchema,
  applicationContextSchema,
} from "../../api/queries/reading";
import { roundBalances } from "../../domain/summaries";
import * as reads from "../persistence/queries/reading";
import { grantRead, grantReadOr } from "./read";

export const listFundingRoundSummaries = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof roundListInput>,
) => {
  return grantRead(db, actor, input, roundListInput, async (tx, request) => {
    const access = await reads.readGrantWorkspaceAccess(tx, actor.userId, request.workspaceSlug);
    if (!access) {
      return { status: "not_found" } as const;
    }
    if (!access.allowed) {
      return { status: "forbidden" } as const;
    }
    const rows = await reads.readRoundSummaries(tx, actor.userId, request);
    const items = rows.slice(0, request.limit).map((row) => roundSummarySchema.parse(row));
    const last = items.at(-1);
    return {
      status: "ok",
      rounds: items,
      nextCursor: rows.length > request.limit && last ? last.roundId : null,
    } as const;
  });
};

export const getFundingRoundOverview = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof roundReadInput>,
) => {
  return grantRead(db, actor, input, roundReadInput, async (tx, request) => {
    const row = await reads.readRoundOverview(tx, actor.userId, request);
    if (!row) {
      return { status: "not_found" } as const;
    }
    const proposed = fromMinorUnits(BigInt(row.proposed));
    const committed = fromMinorUnits(BigInt(row.committed));
    const budget = row.budget === null ? null : decodeMoney(row.budget);
    return {
      status: "ok",
      round: roundOverviewSchema.parse({
        ...row,
        totals: {
          requested: encodeMoney(fromMinorUnits(BigInt(row.requested))),
          unknownRequests: row.unknownRequests,
          ...encodeRoundTotals({
            ...roundBalances(budget, proposed, committed),
            withdrawnApplications: row.withdrawnApplications,
          }),
        },
      }),
    } as const;
  });
};

export const listFundingApplications = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof applicationListInput>,
) => {
  return grantRead(db, actor, input, applicationListInput, async (tx, request) => {
    if (!(await reads.readRoundIdentity(tx, actor.userId, request))) {
      return { status: "not_found" } as const;
    }
    const rows = await reads.readApplicationSummaries(tx, actor.userId, request);
    const items = rows.slice(0, request.limit).map((row) => applicationSummarySchema.parse(row));
    const last = items.at(-1);
    return {
      status: "ok",
      applications: items,
      nextCursor: rows.length > request.limit && last ? last.applicationId : null,
    } as const;
  });
};

export const getFundingApplicationContext = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof applicationReadInput>,
) => {
  return grantRead(db, actor, input, applicationReadInput, async (tx, request) => {
    const row = await reads.readApplicationContext(tx, actor.userId, request);
    return row
      ? ({ status: "ok", application: applicationContextSchema.parse(row) } as const)
      : ({ status: "not_found" } as const);
  });
};

const roundRangeFields = ["offset", "length", "fingerprint", "revision", "criteriaVersion"];
const applicationRangeFields = [
  "offset",
  "length",
  "fingerprint",
  "revision",
  "materialVersion",
  "entryId",
];

const invalidRangeOrNotFound = (rangeFields: string[]) => (error: z.ZodError) =>
  ({
    status: error.issues.some((issue) => rangeFields.includes(String(issue.path[0])))
      ? "invalid_range"
      : "not_found",
  }) as const;

const contentResult = (
  row: Awaited<ReturnType<typeof reads.readApplicationContent>>,
  request: { offset: number; length: number; fingerprint?: string },
) => {
  if (!row || row.content === null || row.fingerprint === null || row.totalCharacters === null) {
    return { status: "not_found" } as const;
  }
  if (
    (request.offset > 0 && request.fingerprint === undefined) ||
    (request.fingerprint !== undefined && request.fingerprint !== row.fingerprint)
  ) {
    return { status: "conflict" } as const;
  }
  if (request.offset > row.totalCharacters) {
    return { status: "invalid_range" } as const;
  }
  const end = Math.min(request.offset + request.length, row.totalCharacters);
  return {
    status: "ok",
    format: "json",
    content: row.content,
    fingerprint: row.fingerprint,
    offset: request.offset,
    nextOffset: end < row.totalCharacters ? end : null,
    totalCharacters: row.totalCharacters,
  } as const;
};

export const getFundingRoundContent = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof roundContentInput>,
) => {
  return grantReadOr(
    db,
    actor,
    input,
    roundContentInput,
    async (tx, request) => {
      if (request.criteriaVersion !== undefined && request.section !== "criteria") {
        return { status: "invalid_range" } as const;
      }
      if (request.section === "preparation_change" && request.revision === undefined) {
        return { status: "invalid_range" } as const;
      }
      return contentResult(await reads.readRoundContent(tx, actor.userId, request), request);
    },
    invalidRangeOrNotFound(roundRangeFields),
  );
};

export const getFundingApplicationContent = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof applicationContentInput>,
) => {
  return grantReadOr(
    db,
    actor,
    input,
    applicationContentInput,
    async (tx, request) => {
      if (request.section === "material" && request.materialVersion === undefined) {
        return { status: "invalid_range" } as const;
      }
      if (
        (request.section === "intake_change" ||
          request.section === "recommendation_change" ||
          request.section === "decision_change") &&
        request.revision === undefined
      ) {
        return { status: "invalid_range" } as const;
      }
      if (
        (request.section === "assessment" || request.section === "review_request") &&
        request.entryId === undefined
      ) {
        return { status: "invalid_range" } as const;
      }
      return contentResult(await reads.readApplicationContent(tx, actor.userId, request), request);
    },
    invalidRangeOrNotFound(applicationRangeFields),
  );
};

export const listFundingRoundHistory = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof roundHistoryInput>,
) => {
  return grantRead(db, actor, input, roundHistoryInput, async (tx, request) => {
    const access = await reads.readGrantWorkspaceAccess(tx, actor.userId, request.workspaceSlug);
    if (!access?.allowed) {
      return { status: "not_found" } as const;
    }
    const rows = await readRoundPreparationHistory(tx, access.organizationId, request);
    const entries = rows
      .slice(0, request.limit)
      .map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() }));
    const last = entries.at(-1);
    return {
      status: "ok",
      entries,
      nextRevision: rows.length > request.limit && last ? last.revision : null,
    } as const;
  });
};

export const listFundingApplicationHistory = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof applicationHistoryInput>,
) => {
  return grantRead(db, actor, input, applicationHistoryInput, async (tx, request) => {
    const access = await reads.readGrantWorkspaceAccess(tx, actor.userId, request.workspaceSlug);
    if (!access?.allowed) {
      return { status: "not_found" } as const;
    }
    const rows = await reads.readApplicationHistorySummaries(tx, actor.userId, request);
    const entries = rows
      .slice(0, request.limit)
      .map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() }));
    const last = entries.at(-1);
    return {
      status: "ok",
      entries,
      nextRevision: rows.length > request.limit && last ? last.revision : null,
    } as const;
  });
};

export const listContactApplications = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof contactApplicationListInput>,
) => {
  return grantRead(db, actor, input, contactApplicationListInput, async (tx, request) => {
    const access = await reads.readGrantWorkspaceAccess(tx, actor.userId, request.workspaceSlug);
    if (!access?.allowed) {
      return { status: "not_found" } as const;
    }
    const rows = await reads.readApplicationSummaries(tx, actor.userId, request);
    const applications = rows.slice(0, request.limit).map((row) =>
      contactApplicationSummarySchema.parse({
        ...row,
        relationships: [
          ...(row.applicantContact ? ["applicant_contact"] : []),
          ...(row.reviewRequested ? ["review_requested"] : []),
          ...(row.assessmentRecorded ? ["assessment_recorded"] : []),
        ],
      }),
    );
    const last = applications.at(-1);
    return {
      status: "ok",
      applications,
      nextCursor: rows.length > request.limit && last ? last.applicationId : null,
    } as const;
  });
};

export const listApplicationReviewSummaries = async (
  db: Database,
  actor: Actor,
  input: z.input<typeof reviewListInput>,
) => {
  return grantRead(db, actor, input, reviewListInput, async (tx, request) => {
    const rows = await reads.readReviewSummaries(tx, actor.userId, request);
    if (!rows) {
      return { status: "not_found" } as const;
    }
    const facts = reviewSummarySchema.omit({ freshness: true, basisComparison: true }).extend({
      recordedCriteria: reviewCriteriaSchema.nullable(),
      currentCriteria: reviewCriteriaSchema.nullable(),
    });
    const reviews = rows.slice(0, request.limit).map((row) => {
      const value = facts.parse(row);
      const basisComparison = compareReviewBasis(
        {
          applicationVersion: value.recordedApplicationVersion,
          criteriaVersion: value.recordedCriteriaVersion,
          criteria: value.recordedCriteria,
        },
        {
          applicationVersion: value.applicationVersion,
          criteriaVersion: value.criteriaVersion,
          criteria: value.currentCriteria,
        },
      );
      const freshness = value.kind === "request" ? "outstanding" : reviewFreshness(basisComparison);
      return reviewSummarySchema.parse({ ...value, basisComparison, freshness });
    });
    const last = reviews.at(-1);
    return {
      status: "ok",
      reviews,
      nextCursor: rows.length > request.limit && last ? `${last.kind}:${last.id}` : null,
    } as const;
  });
};
