import { and, asc, eq, gt, isNull, isNotNull, or, sql } from "drizzle-orm";

import {
  applicationCases,
  materialDrafts,
  materialVersionAnswers,
  materialVersionEvidence,
  materialVersions,
} from "@merit/applications/schema";
import {
  assembleApplicationDetails,
  assembleCurrentSubmission,
  caseWithdrawn,
  readContactsProfileMap,
  readMaterialVersionRecord,
  readWorkingRevisionsMap,
  requestedMoneyData,
} from "@merit/applications/scope";
import { auditEvents } from "@merit/audit/schema";
import { sha256Hex } from "@merit/crypto";
import type { Database } from "@merit/db";
import { decisionAuditAction } from "@merit/decisions/domain";
import { committeeDecisionVersions } from "@merit/decisions/schema";
import {
  decisionRevision,
  readDecisionChange,
  readDecisionStatesMap,
} from "@merit/decisions/scope";
import { decodeMoney, formatMoney, type MoneyData } from "@merit/money";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { recommendationVersions } from "@merit/recommendations/schema";
import {
  readRecommendationChange,
  readCurrentRecommendationsMap,
  recommendationRevision,
} from "@merit/recommendations/scope";
import { assessments, reviewRequests } from "@merit/reviews/schema";
import {
  readAssessmentRecord,
  readReviewRequestRecord,
  readReviewsByCasesMap,
  readReviewSummaryPage,
  reviewRevision,
} from "@merit/reviews/scope";
import { fundingRounds } from "@merit/rounds/schema";
import {
  assembleRoundRecord,
  criteriaVersionKey,
  readCriteriaByVersionsMap,
  managerNeedsReassignment,
  readCriteriaVersionsMap,
  toMoneyData,
} from "@merit/rounds/scope";

import { roundFinancialTotals } from "./round-totals";

const displayMoney = (value: MoneyData | null) =>
  value === null ? null : formatMoney(decodeMoney(value), "en-IE");

const withRequestedDisplay = <T extends { requested: MoneyData | null }>(record: T) => ({
  ...record,
  requestedDisplay: displayMoney(record.requested),
});

const withAssessmentAmounts = (
  assessment: NonNullable<Awaited<ReturnType<typeof readAssessmentRecord>>>,
) => ({
  ...assessment,
  versions: assessment.versions.map((version) => ({
    ...version,
    proposedAmountDisplay: displayMoney(version.content.amount),
  })),
});

const roundFields = {
  roundId: fundingRounds.id,
  title: fundingRounds.title,
  endedAt: fundingRounds.endedAt,
  preparationRevision: fundingRounds.revision,
  criteriaVersion: fundingRounds.criteriaVersion,
  budgetMinorUnits: fundingRounds.budgetMinorUnits,
  currency: fundingRounds.currency,
  applicationCount: sql<number>`(select count(*)::integer from ${applicationCases} a where a.organization_id = ${fundingRounds.organizationId} and a.round_id = ${fundingRounds.id})`,
};

const applicationFields = {
  applicationId: applicationCases.id,
  roundId: fundingRounds.id,
  title: materialVersions.title,
  applicationVersion: applicationCases.materialVersion,
  intakeRevision: applicationCases.revision,
  reviewRevision,
  recommendationRevision,
  decisionRevision,
  intakeStatus: applicationCases.intakeStatus,
  withdrawn: caseWithdrawn,
  requestedMinorUnits: materialVersions.requestedMinorUnits,
  requestedCurrency: materialVersions.requestedCurrency,
  contactId: applicationCases.contactId,
  hasWorkingRevision: sql<boolean>`exists(select 1 from ${materialDrafts} where ${materialDrafts.caseId} = ${applicationCases.id})`,
};

const withRoundBudget = <
  T extends { budgetMinorUnits: string | null; currency: "EUR"; endedAt: Date | null },
>({
  budgetMinorUnits,
  endedAt,
  currency,
  ...rest
}: T) => ({
  ...rest,
  ...(endedAt ? { endedAt: endedAt.toISOString() } : {}),
  budget: toMoneyData(budgetMinorUnits, currency),
});

const withRequestedMoney = <
  T extends { requestedMinorUnits: string | null; requestedCurrency: "EUR" | null },
>({
  requestedMinorUnits,
  requestedCurrency,
  ...rest
}: T) => ({
  ...rest,
  requested: requestedMoneyData(requestedMinorUnits, requestedCurrency),
});

export const readGrantWorkspaceAccess = async (db: Database, actor: string, slug: string) => {
  const workspace = authorizedWorkspaces(db, actor, "read_workspace", slug);
  const [row] = await db
    .select({ organizationId: workspace.id, allowed: workspace.canWorkOnGrants })
    .from(workspace);
  return row;
};

export const readRoundSummaries = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    after?: string;
    limit: number;
    lifecycle?: "in_progress" | "ended";
  },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const rows = await db
    .select(roundFields)
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(
      and(
        input.after ? gt(fundingRounds.id, input.after) : undefined,
        input.lifecycle === "in_progress" ? isNull(fundingRounds.endedAt) : undefined,
        input.lifecycle === "ended" ? isNotNull(fundingRounds.endedAt) : undefined,
      ),
    )
    .orderBy(fundingRounds.id)
    .limit(input.limit + 1);
  return rows.map(withRoundBudget);
};

export const readRoundIdentity = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; roundId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({ roundId: fundingRounds.id, organizationId: workspace.id })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(eq(fundingRounds.id, input.roundId));
  return row;
};

export const readApplicationIdentity = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({ applicationId: applicationCases.id, organizationId: workspace.id })
    .from(applicationCases)
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  return row;
};

export const readRoundOverview = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; roundId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const totals = roundFinancialTotals(db);
  const [row] = await db
    .select({
      ...roundFields,
      managerUserId: fundingRounds.managerUserId,
      managerNeedsReassignment,
      applicationCount: totals.applicationCount,
      requested: totals.requested,
      unknownRequests: totals.unknownRequests,
      withdrawnApplications: totals.withdrawnApplications,
      proposed: totals.proposed,
      committed: totals.committed,
    })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .crossJoinLateral(totals)
    .where(eq(fundingRounds.id, input.roundId));
  return row ? withRoundBudget(row) : undefined;
};

export const readApplicationSummaries = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    roundId?: string;
    contactId?: string;
    after?: string;
    limit: number;
  },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const relationships = input.contactId
    ? {
        applicantContact: sql<boolean>`coalesce(${applicationCases.contactId} = ${input.contactId}, false)`,
        reviewRequested: sql<boolean>`exists(select 1 from ${reviewRequests} where ${reviewRequests.caseId} = ${applicationCases.id} and ${reviewRequests.contactId} = ${input.contactId})`,
        assessmentRecorded: sql<boolean>`exists(select 1 from ${assessments} where ${assessments.caseId} = ${applicationCases.id} and ${assessments.contactId} = ${input.contactId})`,
      }
    : undefined;
  const rows = await db
    .select({
      ...applicationFields,
      ...(relationships ? { roundTitle: fundingRounds.title, ...relationships } : {}),
    })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(
      and(
        input.roundId ? eq(fundingRounds.id, input.roundId) : undefined,
        relationships ? or(...Object.values(relationships)) : undefined,
        input.after ? gt(applicationCases.id, input.after) : undefined,
      ),
    )
    .orderBy(applicationCases.id)
    .limit(input.limit + 1);
  return rows.map(withRequestedMoney);
};

export const readApplicationContext = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({
      ...applicationFields,
      criteriaVersion: fundingRounds.criteriaVersion,
      roundEndedAt: fundingRounds.endedAt,
      roundPreparationRevision: fundingRounds.revision,
      lastIntakeRevision: applicationCases.revision,
      lastRecommendationRevision: recommendationRevision,
    })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  if (!row) {
    return undefined;
  }
  const decision = (await readDecisionStatesMap(db, [row.applicationId])).get(row.applicationId);
  return {
    ...withRequestedDisplay(withRequestedMoney(row)),
    roundEndedAt: row.roundEndedAt?.toISOString() ?? null,
    decision: decision?.versions[0] ?? null,
  };
};

// Slicing serialized sections by Unicode code points bounds payloads at the server boundary,
// with a content fingerprint binding every subsequent chunk to the same snapshot.
export const contentFingerprint = async (json: string) => (await sha256Hex(json)).slice(0, 32);

const sliceJsonValue = async (value: unknown, offset: number, length: number) => {
  const json = JSON.stringify(value);
  const fingerprint = await contentFingerprint(json);
  // JSON.stringify escapes lone surrogates. Each low surrogate left in the text is
  // the second UTF-16 unit of one code point, including when a chunk ends on it.
  let start = offset;
  let end = offset + length;
  let pairs = 0;
  for (const match of json.matchAll(/[\uDC00-\uDFFF]/g)) {
    const character = match.index - 1 - pairs;
    if (character < offset) {
      start++;
    }
    if (character < offset + length) {
      end++;
    }
    pairs++;
  }
  return { content: json.slice(start, end), fingerprint, totalCharacters: json.length - pairs };
};

const readIntakeOrPreparationChange = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    recordId: string;
    revision: number;
    offset: number;
    length: number;
  },
  kind: "intake" | "preparation",
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({
      revision: auditEvents.targetRevision,
      action: auditEvents.action,
      details: auditEvents.details,
      actorUserId: auditEvents.actorUserId,
      actorName: auditEvents.actorName,
      formatVersion: auditEvents.formatVersion,
      provenance: auditEvents.provenance,
      recordedAt: auditEvents.recordedAt,
    })
    .from(auditEvents)
    .innerJoin(workspace, eq(workspace.id, auditEvents.organizationId))
    .where(
      and(
        eq(auditEvents.targetId, input.recordId),
        eq(auditEvents.targetType, kind === "intake" ? "application" : "round"),
        eq(auditEvents.targetRevision, input.revision),
      ),
    );
  if (!row) {
    return undefined;
  }
  const details = (row.details ?? {}) as Record<string, unknown>;
  return sliceJsonValue(
    {
      revision: row.revision,
      action: row.action,
      reason: details.reason ?? null,
      actorUserId: row.actorUserId,
      actorName: row.actorName,
      formatVersion: row.formatVersion,
      provenance: row.provenance,
      recordedAt: row.recordedAt.toISOString(),
      before: details.before ?? null,
      after: details.after ?? null,
    },
    input.offset,
    input.length,
  );
};

export const readRoundContent = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    roundId: string;
    section: "details" | "criteria" | "criteria_history" | "preparation_change";
    criteriaVersion?: number;
    revision?: number;
    offset: number;
    length: number;
  },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  if (input.section === "preparation_change") {
    return readIntakeOrPreparationChange(
      db,
      actor,
      { ...input, recordId: input.roundId, revision: input.revision ?? -1 },
      "preparation",
    );
  }
  const [row] = await db
    .select({ round: fundingRounds, foundation: workspace.name })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(eq(fundingRounds.id, input.roundId));
  if (!row) {
    return undefined;
  }

  if (input.section === "details") {
    const {
      criteria: _criteria,
      criteriaVersion: _criteriaVersion,
      criteriaHistory: _criteriaHistory,
      ...details
    } = assembleRoundRecord(row.round, row.foundation, []);
    return sliceJsonValue(details, input.offset, input.length);
  }
  if (input.section === "criteria") {
    const version = input.criteriaVersion ?? row.round.criteriaVersion;
    const versions = await readCriteriaByVersionsMap(db, [{ roundId: row.round.id, version }]);
    const criteria = versions.get(criteriaVersionKey(row.round.id, version));
    if (!criteria && input.criteriaVersion !== undefined) {
      return undefined;
    }
    return sliceJsonValue(criteria ?? [], input.offset, input.length);
  }
  const historyMap = await readCriteriaVersionsMap(db, [row.round.id]);
  return sliceJsonValue(historyMap.get(row.round.id) ?? [], input.offset, input.length);
};

type ApplicationContentInput = {
  workspaceSlug: string;
  applicationId: string;
  section:
    | "details"
    | "submission"
    | "pdfs"
    | "material"
    | "evidence"
    | "reviews"
    | "assessment"
    | "review_request"
    | "working_revision"
    | "recommendation"
    | "decision"
    | "intake_change"
    | "recommendation_change"
    | "decision_change";
  entryId?: string;
  materialVersion?: number;
  revision?: number;
  offset: number;
  length: number;
};

const readCurrentSubmissionPayload = async (
  db: Database,
  caseRow: typeof applicationCases.$inferSelect,
  materialRow: typeof materialVersions.$inferSelect,
) => {
  const [answerRows, contactsMap] = await Promise.all([
    materialRow.submissionVersion !== null
      ? db
          .select()
          .from(materialVersionAnswers)
          .where(
            and(
              eq(materialVersionAnswers.caseId, caseRow.id),
              eq(materialVersionAnswers.materialVersion, caseRow.materialVersion),
            ),
          )
          .orderBy(asc(materialVersionAnswers.position))
      : Promise.resolve([]),
    readContactsProfileMap(db, caseRow.organizationId, [caseRow.contactId]),
  ]);
  const answers = answerRows.map((a) => ({
    questionId: a.questionId,
    question: a.question,
    response: a.response,
  }));
  const contact = caseRow.contactId ? contactsMap.get(caseRow.contactId) : undefined;
  return assembleCurrentSubmission(materialRow, answers, contact) ?? null;
};

const readCurrentDetailsOrSubmission = async (
  db: Database,
  caseRow: typeof applicationCases.$inferSelect,
  section: "details" | "submission",
) => {
  const [materialRow] = await db
    .select()
    .from(materialVersions)
    .where(
      and(
        eq(materialVersions.caseId, caseRow.id),
        eq(materialVersions.version, caseRow.materialVersion),
      ),
    );
  if (!materialRow) {
    return { found: false };
  }
  return {
    found: true,
    value:
      section === "details"
        ? withRequestedDisplay(assembleApplicationDetails(caseRow, materialRow))
        : await readCurrentSubmissionPayload(db, caseRow, materialRow),
  };
};

const readEvidenceSection = async (db: Database, caseRow: typeof applicationCases.$inferSelect) => {
  const rows = await db
    .select()
    .from(materialVersionEvidence)
    .where(
      and(
        eq(materialVersionEvidence.caseId, caseRow.id),
        eq(materialVersionEvidence.materialVersion, caseRow.materialVersion),
      ),
    )
    .orderBy(asc(materialVersionEvidence.position));
  return {
    found: true,
    value: rows.map((row) => ({ version: row.evidenceVersion, passage: row.passage })),
  };
};

const optionalResult = (value: unknown) => (value ? { found: true, value } : { found: false });

type SectionReader = (
  db: Database,
  caseRow: typeof applicationCases.$inferSelect,
  input: ApplicationContentInput,
) => Promise<{ found: boolean; value?: unknown }>;

const sectionReaders: Partial<Record<ApplicationContentInput["section"], SectionReader>> = {
  details: (db, caseRow) => readCurrentDetailsOrSubmission(db, caseRow, "details"),
  submission: (db, caseRow) => readCurrentDetailsOrSubmission(db, caseRow, "submission"),
  material: async (db, caseRow, input) =>
    optionalResult(await readMaterialVersionRecord(db, caseRow.id, input.materialVersion ?? -1)),
  pdfs: async (db, caseRow, input) => {
    const [material] = await db
      .select({ pdfs: materialVersions.pdfs })
      .from(materialVersions)
      .where(
        and(
          eq(materialVersions.caseId, caseRow.id),
          eq(materialVersions.version, input.materialVersion ?? -1),
        ),
      );
    return material ? { found: true, value: material.pdfs } : { found: false };
  },
  evidence: (db, caseRow) => readEvidenceSection(db, caseRow),
  reviews: async (db, caseRow) => {
    const reviews = (await readReviewsByCasesMap(db, [caseRow.id])).get(caseRow.id);
    return {
      found: true,
      value: reviews && { ...reviews, assessments: reviews.assessments.map(withAssessmentAmounts) },
    };
  },
  assessment: async (db, caseRow, input) => {
    if (!input.entryId) {
      return { found: false };
    }
    const assessment = await readAssessmentRecord(db, caseRow.id, input.entryId);
    return optionalResult(assessment && withAssessmentAmounts(assessment));
  },
  review_request: async (db, caseRow, input) =>
    input.entryId
      ? optionalResult(await readReviewRequestRecord(db, caseRow.id, input.entryId))
      : { found: false },
  working_revision: async (db, caseRow) => ({
    found: true,
    value: (await readWorkingRevisionsMap(db, [caseRow.id])).get(caseRow.id) ?? null,
  }),
  recommendation: async (db, caseRow) => ({
    found: true,
    value:
      (await readCurrentRecommendationsMap(db, [caseRow.id])).get(caseRow.id)?.recommendation ??
      null,
  }),
  recommendation_change: async (db, caseRow, input) =>
    optionalResult(await readRecommendationChange(db, caseRow.id, input.revision ?? -1)),
  decision: async (db, caseRow) => ({
    found: true,
    value: (await readDecisionStatesMap(db, [caseRow.id])).get(caseRow.id)?.versions[0] ?? null,
  }),
  decision_change: async (db, caseRow, input) =>
    optionalResult(await readDecisionChange(db, caseRow.id, input.revision ?? -1)),
};

const resolveApplicationSection = async (
  db: Database,
  caseRow: typeof applicationCases.$inferSelect,
  input: ApplicationContentInput,
): Promise<{ found: boolean; value?: unknown }> => {
  const reader = sectionReaders[input.section];
  return reader ? reader(db, caseRow, input) : { found: false };
};

export const readAuthorizedApplicationCase = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [authorized] = await db
    .select({ caseRow: applicationCases })
    .from(applicationCases)
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  return authorized?.caseRow;
};

export const readApplicationContent = async (
  db: Database,
  actor: string,
  input: ApplicationContentInput,
) => {
  if (input.section === "intake_change") {
    return readIntakeOrPreparationChange(
      db,
      actor,
      { ...input, recordId: input.applicationId, revision: input.revision ?? -1 },
      "intake",
    );
  }
  const caseRow = await readAuthorizedApplicationCase(db, actor, input);
  if (!caseRow) {
    return undefined;
  }

  const resolved = await resolveApplicationSection(db, caseRow, input);
  if (!resolved.found) {
    return undefined;
  }
  return sliceJsonValue(resolved.value, input.offset, input.length);
};

type HistorySummaryInput = {
  workspaceSlug: string;
  applicationId: string;
  history: "intake" | "recommendation" | "decision";
  afterRevision?: number;
  limit: number;
};

// Versions, not audit events, are a decision's history: a seeded demo decision has no event.
const readDecisionHistorySummaries = async (
  db: Database,
  workspace: ReturnType<typeof authorizedWorkspaces>,
  input: HistorySummaryInput,
) => {
  const rows = await db
    .select({
      revision: committeeDecisionVersions.revision,
      recordedAt: committeeDecisionVersions.recordedAt,
    })
    .from(committeeDecisionVersions)
    .innerJoin(applicationCases, eq(applicationCases.id, committeeDecisionVersions.caseId))
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(
      and(
        eq(applicationCases.id, input.applicationId),
        input.afterRevision === undefined
          ? undefined
          : gt(committeeDecisionVersions.revision, input.afterRevision),
      ),
    )
    .orderBy(committeeDecisionVersions.revision)
    .limit(input.limit + 1);
  return rows.map(({ revision, recordedAt }) => ({
    revision,
    action: decisionAuditAction(revision),
    recordedAt,
  }));
};

export const readApplicationHistorySummaries = (
  db: Database,
  actor: string,
  input: HistorySummaryInput,
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  // History remains available after an eligible record is deleted. Workspace
  // authorization is joined to the history owner's organization on every call.
  const history = auditEvents;
  if (input.history === "recommendation") {
    return db
      .select({
        revision: recommendationVersions.revision,
        action: sql<string>`'recommendation'`,
        recordedAt: recommendationVersions.recordedAt,
      })
      .from(recommendationVersions)
      .innerJoin(applicationCases, eq(applicationCases.id, recommendationVersions.caseId))
      .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
      .where(
        and(
          eq(applicationCases.id, input.applicationId),
          input.afterRevision === undefined
            ? undefined
            : gt(recommendationVersions.revision, input.afterRevision),
        ),
      )
      .orderBy(recommendationVersions.revision)
      .limit(input.limit + 1);
  }
  if (input.history === "decision") {
    return readDecisionHistorySummaries(db, workspace, input);
  }
  return db
    .select({
      revision: sql<number>`${history.targetRevision}`,
      action: history.action,
      recordedAt: history.recordedAt,
    })
    .from(history)
    .innerJoin(workspace, eq(workspace.id, history.organizationId))
    .where(
      and(
        eq(history.targetId, input.applicationId),
        eq(history.targetType, "application"),
        input.afterRevision === undefined
          ? undefined
          : gt(history.targetRevision, input.afterRevision),
      ),
    )
    .orderBy(history.targetRevision)
    .limit(input.limit + 1);
};

export const readReviewSummaries = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string; after?: string; limit: number },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [selected] = await db
    .select({
      caseId: applicationCases.id,
      roundId: fundingRounds.id,
      applicationVersion: applicationCases.materialVersion,
      reviewRevision,
      criteriaVersion: fundingRounds.criteriaVersion,
    })
    .from(applicationCases)
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  return selected ? readReviewSummaryPage(db, selected, input) : undefined;
};
