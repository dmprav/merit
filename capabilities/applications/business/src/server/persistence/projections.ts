import { and, asc, eq, inArray } from "drizzle-orm";

import { contacts } from "@merit/contacts/schema";
import type { Database } from "@merit/db";

import { type ApplicationPdf } from "../../domain/pdf";
import { requestedMoneyData } from "./case-funding";
import {
  type applicationCases,
  materialVersions,
  materialVersionAnswers,
  materialVersionEvidence,
  materialDrafts,
  materialDraftAnswers,
} from "./schema";

export {
  requestedMoneyData,
  caseWithdrawn,
  activeCase,
  roundWithdrawnCount,
  currentApplicationMaterialJoin,
  applicationFundingRoundJoin,
  readCaseFundingContext,
} from "./case-funding";
export {
  applicationSearchTitle,
  applicationSearchApplicant,
  applicationSearchTitleOrder,
  applicationSearchMatch,
  applicationPhraseMatch,
  applicationSearchRank,
} from "./application-search";
export { findCasePdfReference } from "./application-pdf";

type AnswerRecord = { questionId: string; question: string; response: string };

type EvidenceRecord = { version: number; passage: string };

type ContactProfile = { name: string; email: string };

type MaterialRow = typeof materialVersions.$inferSelect;

type CaseRow = typeof applicationCases.$inferSelect;

type ApplicationMaterialData = {
  title: string;
  version: number;
  requested: { minorUnits: string; currency: "EUR" } | null;
  submission?: {
    version: number;
    organization?: string;
    submittedOn?: string;
    projectPeriod?: string;
    pdfs?: ApplicationPdf[];
    answers: AnswerRecord[];
  };
  evidence: EvidenceRecord[];
};

export const materialVersionKey = (caseId: string, version: number) => `${caseId}:${version}`;

const assembleWithdrawal = (caseRow: CaseRow) =>
  caseRow.withdrawnOn === null ||
  caseRow.withdrawalReason === null ||
  caseRow.withdrawalRecorderUserId === null ||
  caseRow.withdrawalRecorderName === null ||
  caseRow.withdrawalRecordedAt === null
    ? undefined
    : {
        withdrawnOn: caseRow.withdrawnOn,
        reason: caseRow.withdrawalReason,
        recorder: {
          userId: caseRow.withdrawalRecorderUserId,
          name: caseRow.withdrawalRecorderName,
          recordedAt: caseRow.withdrawalRecordedAt.toISOString(),
        },
      };

const assembleSummaryAuthor = (caseRow: CaseRow) =>
  caseRow.summaryAuthorUserId === null ||
  caseRow.summaryAuthorName === null ||
  caseRow.summaryRecordedAt === null
    ? undefined
    : {
        userId: caseRow.summaryAuthorUserId,
        name: caseRow.summaryAuthorName,
        recordedAt: caseRow.summaryRecordedAt.toISOString(),
      };

const assembleRecordedSubmission = (row: MaterialRow, answers: AnswerRecord[]) => {
  if (row.submissionVersion === null) {
    return undefined;
  }

  return {
    version: row.submissionVersion,
    ...(row.applicantOrganization !== null ? { organization: row.applicantOrganization } : {}),
    ...(row.submittedOn !== null ? { submittedOn: row.submittedOn } : {}),
    ...(row.projectPeriod !== null ? { projectPeriod: row.projectPeriod } : {}),
    ...(row.pdfs.length ? { pdfs: row.pdfs } : {}),
    answers,
  };
};

const assembleMaterialContent = (
  row: MaterialRow,
  answers: AnswerRecord[],
  evidence: EvidenceRecord[],
): ApplicationMaterialData => {
  const submission = assembleRecordedSubmission(row, answers);
  return {
    title: row.title,
    version: row.version,
    requested: requestedMoneyData(row.requestedMinorUnits, row.requestedCurrency),
    ...(submission ? { submission } : {}),
    evidence,
  };
};

export const assembleCurrentSubmission = (
  row: MaterialRow,
  answers: AnswerRecord[],
  contact?: ContactProfile,
) => {
  const recorded = assembleRecordedSubmission(row, answers);
  if (!contact) {
    return recorded;
  }
  return {
    ...(recorded ?? { version: row.version, answers: [] }),
    contact: contact.name,
    contactEmail: contact.email,
  };
};

export const assembleApplicationDetails = (caseRow: CaseRow, materialRow: MaterialRow) => {
  const withdrawal = assembleWithdrawal(caseRow);
  const summaryAuthor = assembleSummaryAuthor(caseRow);
  return {
    id: caseRow.id,
    title: materialRow.title,
    version: caseRow.materialVersion,
    requested: requestedMoneyData(materialRow.requestedMinorUnits, materialRow.requestedCurrency),
    intakeStatus: caseRow.intakeStatus,
    ...(withdrawal ? { withdrawal } : {}),
    ...(summaryAuthor ? { summaryAuthor } : {}),
    summary: caseRow.summary,
    contactId: caseRow.contactId,
    attention: caseRow.attention,
  };
};

const assembleIntakeApplication = (
  caseRow: CaseRow,
  materialRow: MaterialRow,
  answers: AnswerRecord[],
  evidence: EvidenceRecord[],
  contact?: ContactProfile,
) => {
  const submission = assembleCurrentSubmission(materialRow, answers, contact);
  return {
    ...assembleApplicationDetails(caseRow, materialRow),
    evidence,
    ...(submission ? { submission } : {}),
  };
};

type MaterialBundle = {
  row: MaterialRow;
  answers: AnswerRecord[];
  evidence: EvidenceRecord[];
};

const readMaterialBundles = async (
  db: Database,
  targets: { caseId: string; version: number }[],
): Promise<Map<string, MaterialBundle>> => {
  const result = new Map<string, MaterialBundle>();
  if (targets.length === 0) {
    return result;
  }
  const caseIds = [...new Set(targets.map((target) => target.caseId))];
  const versions = [...new Set(targets.map((target) => target.version))];
  const targetKeys = new Set(
    targets.map((target) => materialVersionKey(target.caseId, target.version)),
  );

  const [rows, answers, evidence] = await Promise.all([
    db
      .select()
      .from(materialVersions)
      .where(
        and(inArray(materialVersions.caseId, caseIds), inArray(materialVersions.version, versions)),
      ),
    db
      .select()
      .from(materialVersionAnswers)
      .where(
        and(
          inArray(materialVersionAnswers.caseId, caseIds),
          inArray(materialVersionAnswers.materialVersion, versions),
        ),
      )
      .orderBy(asc(materialVersionAnswers.position)),
    db
      .select()
      .from(materialVersionEvidence)
      .where(
        and(
          inArray(materialVersionEvidence.caseId, caseIds),
          inArray(materialVersionEvidence.materialVersion, versions),
        ),
      )
      .orderBy(asc(materialVersionEvidence.position)),
  ]);

  const answersByKey = new Map<string, AnswerRecord[]>();
  for (const row of answers) {
    const key = materialVersionKey(row.caseId, row.materialVersion);
    if (!targetKeys.has(key)) {
      continue;
    }
    const list = answersByKey.get(key) ?? [];
    list.push({ questionId: row.questionId, question: row.question, response: row.response });
    answersByKey.set(key, list);
  }

  const evidenceByKey = new Map<string, EvidenceRecord[]>();
  for (const row of evidence) {
    const key = materialVersionKey(row.caseId, row.materialVersion);
    if (!targetKeys.has(key)) {
      continue;
    }
    const list = evidenceByKey.get(key) ?? [];
    list.push({ version: row.evidenceVersion, passage: row.passage });
    evidenceByKey.set(key, list);
  }

  for (const row of rows) {
    const key = materialVersionKey(row.caseId, row.version);
    if (targetKeys.has(key)) {
      result.set(key, {
        row,
        answers: answersByKey.get(key) ?? [],
        evidence: evidenceByKey.get(key) ?? [],
      });
    }
  }

  return result;
};

const materialVersionRecord = (bundle: MaterialBundle) => ({
  version: bundle.row.version,
  content: assembleMaterialContent(bundle.row, bundle.answers, bundle.evidence),
  source: { kind: bundle.row.sourceKind },
  changeKind: bundle.row.changeKind,
  reason: bundle.row.reason,
  recordedByUserId: bundle.row.recordedByUserId,
  recordedAt: bundle.row.recordedAt.toISOString(),
});

export const readMaterialVersionRecordsMap = async (
  db: Database,
  targets: { caseId: string; version: number }[],
) => {
  const bundles = await readMaterialBundles(db, targets);
  return new Map(
    Array.from(bundles, ([key, bundle]) => [key, materialVersionRecord(bundle)] as const),
  );
};

export const readMaterialVersionRecord = async (db: Database, caseId: string, version: number) =>
  (await readMaterialVersionRecordsMap(db, [{ caseId, version }])).get(
    materialVersionKey(caseId, version),
  );

export const readContactsProfileMap = async (
  db: Database,
  organizationId: string,
  contactIds: (string | null)[],
  lock?: "share",
) => {
  const uniqueIds = [...new Set(contactIds.filter((id): id is string => id !== null))];
  if (uniqueIds.length === 0) {
    return new Map<string, ContactProfile>();
  }
  const query = db
    .select({ id: contacts.id, name: contacts.name, email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.organizationId, organizationId), inArray(contacts.id, uniqueIds)));
  const rows = await (lock ? query.for(lock) : query);
  return new Map(rows.map((row) => [row.id, { name: row.name, email: row.email }]));
};

export const readIntakeApplicationsMap = async (
  db: Database,
  organizationId: string,
  cases: CaseRow[],
  contactLock?: "share",
) => {
  if (cases.length === 0) {
    return new Map<string, ReturnType<typeof assembleIntakeApplication>>();
  }
  const [bundles, contactsMap] = await Promise.all([
    readMaterialBundles(
      db,
      cases.map((row) => ({ caseId: row.id, version: row.materialVersion })),
    ),
    readContactsProfileMap(
      db,
      organizationId,
      cases.map((row) => row.contactId),
      contactLock,
    ),
  ]);
  const result = new Map<string, ReturnType<typeof assembleIntakeApplication>>();
  for (const caseRow of cases) {
    const bundle = bundles.get(materialVersionKey(caseRow.id, caseRow.materialVersion));
    if (!bundle) {
      continue;
    }
    const contact = caseRow.contactId ? contactsMap.get(caseRow.contactId) : undefined;
    result.set(
      caseRow.id,
      assembleIntakeApplication(caseRow, bundle.row, bundle.answers, bundle.evidence, contact),
    );
  }
  return result;
};

export const readWorkingRevisionsMap = async (db: Database, caseIds: string[]) => {
  const uniqueIds = [...new Set(caseIds)];
  const result = new Map<
    string,
    {
      kind: "correction" | "revision";
      reason: string;
      content: {
        title: string;
        applicant: string;
        projectPeriod?: string;
        requested: string;
        pdfs: ApplicationPdf[];
        answers: AnswerRecord[];
      };
    }
  >();
  if (uniqueIds.length === 0) {
    return result;
  }
  const [drafts, answers] = await Promise.all([
    db.select().from(materialDrafts).where(inArray(materialDrafts.caseId, uniqueIds)),
    db
      .select()
      .from(materialDraftAnswers)
      .where(inArray(materialDraftAnswers.caseId, uniqueIds))
      .orderBy(asc(materialDraftAnswers.position)),
  ]);
  const answersByCase = new Map<string, AnswerRecord[]>();
  for (const answer of answers) {
    const list = answersByCase.get(answer.caseId) ?? [];
    list.push({
      questionId: answer.questionId,
      question: answer.question,
      response: answer.response,
    });
    answersByCase.set(answer.caseId, list);
  }
  for (const draft of drafts) {
    result.set(draft.caseId, {
      kind: draft.kind,
      reason: draft.reason,
      content: {
        title: draft.title,
        applicant: draft.applicant,
        ...(draft.projectPeriod !== null ? { projectPeriod: draft.projectPeriod } : {}),
        requested: draft.requested,
        pdfs: draft.pdfs,
        answers: answersByCase.get(draft.caseId) ?? [],
      },
    });
  }
  return result;
};
