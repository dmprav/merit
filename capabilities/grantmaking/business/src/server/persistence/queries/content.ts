import { and, asc, eq } from "drizzle-orm";

import {
  applicationCases,
  materialVersionAnswers,
  materialVersionEvidence,
  materialVersions,
} from "@merit/applications/schema";
import {
  assembleApplicationDetails,
  assembleCurrentSubmission,
  readContactsProfileMap,
  readMaterialVersionRecord,
  readWorkingRevisionsMap,
} from "@merit/applications/scope";
import { auditEvents } from "@merit/audit/schema";
import { sha256Hex } from "@merit/crypto";
import type { Database } from "@merit/db";
import { readDecisionChange, readDecisionStatesMap } from "@merit/decisions/scope";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import {
  readRecommendationChange,
  readCurrentRecommendationsMap,
} from "@merit/recommendations/scope";
import {
  readAssessmentRecord,
  readReviewRequestRecord,
  readReviewsByCasesMap,
} from "@merit/reviews/scope";
import { fundingRounds } from "@merit/rounds/schema";
import {
  assembleRoundRecord,
  criteriaVersionKey,
  readCriteriaByVersionsMap,
  readCriteriaVersionsMap,
} from "@merit/rounds/scope";

import { withRequestedDisplay, withAssessmentAmounts } from "./requested-money";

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
