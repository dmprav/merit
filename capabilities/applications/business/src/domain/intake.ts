import { z } from "zod";

import { calendarDateSchema } from "@merit/dates";
import { parseMoney } from "@merit/money";

import {
  intakeContentChangeSchema,
  workingRevisionSchema,
  withdrawalReasonSchema,
  intakeDetailsSchema,
  type WorkingRevision,
  type IntakeContent,
  missingIntakeFields,
  sameIntakeContent,
  intakeContent,
  mergeIntakeContent,
} from "./intake-content";
import { isWithdrawn, type IntakeApplication, type ApplicationUsage } from "./model";
import { materialVersionSchema } from "./versions";

export {
  intakeLimits,
  intakeDetailsSchema,
  intakeContentSchema,
  type IntakeContent,
  workingRevisionSchema,
  type WorkingRevision,
  intakeContent,
  missingIntakeFields,
} from "./intake-content";

export const intakeChanges = {
  saveContent: z.strictObject({
    action: z.literal("save_content"),
    content: intakeContentChangeSchema,
    contactId: z.uuid().nullable().optional(),
  }),
  startRevision: z.strictObject({
    action: z.literal("start_revision"),
    kind: z.enum(["correction", "revision"]),
  }),
  saveRevision: z.strictObject({
    action: z.literal("save_revision"),
    draft: workingRevisionSchema.extend({ content: intakeContentChangeSchema }),
    contactId: z.uuid().nullable().optional(),
  }),
  publishRevision: z.strictObject({ action: z.literal("publish_revision") }),
  discardRevision: z.strictObject({ action: z.literal("discard_revision") }),
  markReady: z.strictObject({ action: z.literal("mark_ready") }),
  delete: z.strictObject({ action: z.literal("delete") }),
  withdraw: z.strictObject({
    action: z.literal("withdraw"),
    withdrawnOn: calendarDateSchema,
    reason: withdrawalReasonSchema,
  }),
  reinstate: z.strictObject({ action: z.literal("reinstate"), reason: withdrawalReasonSchema }),
  details: intakeDetailsSchema.extend({ action: z.literal("details") }),
};

export const intakeChangeSchema = z.discriminatedUnion("action", [
  intakeChanges.saveContent,
  intakeChanges.startRevision,
  intakeChanges.saveRevision,
  intakeChanges.publishRevision,
  intakeChanges.discardRevision,
  intakeChanges.markReady,
  intakeChanges.delete,
  intakeChanges.withdraw,
  intakeChanges.reinstate,
  intakeChanges.details,
]);

export type IntakeChange = z.infer<typeof intakeChangeSchema>;

export type IntakeChangeError =
  | "revision_required"
  | "incomplete_application"
  | "revision_unavailable"
  | "reason_required"
  | "unchanged_revision"
  | "application_in_use"
  | "application_withdrawn"
  | "application_not_withdrawn"
  | "application_has_commitment"
  | "withdrawal_date_in_future";

type IntakeState = Pick<IntakeApplication, "intakeStatus" | "withdrawal">;

export const canDeleteApplication = (application: IntakeState, usage: ApplicationUsage) =>
  !isWithdrawn(application) &&
  application.intakeStatus === "in_preparation" &&
  !usage.hasRecommendation &&
  !usage.hasDecision &&
  !usage.hasReviews;

export const canStartIntakeRevision = (application: IntakeState, working: WorkingRevision | null) =>
  !isWithdrawn(application) && application.intakeStatus !== "in_preparation" && working === null;

export const canEditIntakeContent = (
  application: IntakeState,
  working: Pick<WorkingRevision, "kind"> | null,
) =>
  !isWithdrawn(application) && (application.intakeStatus === "in_preparation" || working !== null);

const withNewMaterialVersion = (
  application: IntakeApplication,
  content: IntakeContent,
): IntakeApplication => {
  const parsed = content.requested ? parseMoney(content.requested) : null;
  const version = materialVersionSchema.parse(application.version + 1);

  return {
    ...application,
    title: content.title,
    version,
    requested: parsed?.ok ? parsed.value : null,
    submission: {
      ...application.submission,
      version,
      organization: content.applicant,
      ...(content.projectPeriod !== undefined ? { projectPeriod: content.projectPeriod } : {}),
      ...(content.pdfs ? { pdfs: content.pdfs } : {}),
      answers: content.answers,
    },
  };
};

const revisionPublicationProblem = (
  application: IntakeApplication,
  workingRevision: WorkingRevision,
) => {
  if (!workingRevision.reason) {
    return "reason_required";
  }
  if (missingIntakeFields(workingRevision.content).length) {
    return "incomplete_application";
  }
  if (
    sameIntakeContent(intakeContent(application), {
      ...intakeContent(application),
      ...workingRevision.content,
    })
  ) {
    return "unchanged_revision";
  }
  return null;
};

const invalidIntakeChange = (error: IntakeChangeError) => ({ ok: false, error }) as const;

const prepareContentSave = (
  application: IntakeApplication,
  workingRevision: WorkingRevision | null,
  change: Partial<IntakeContent>,
) => {
  if (application.intakeStatus !== "in_preparation") {
    return invalidIntakeChange("revision_required");
  }

  const currentContent = intakeContent(application);
  const content = mergeIntakeContent(currentContent, change);

  return {
    ok: true,
    application: sameIntakeContent(currentContent, content)
      ? application
      : withNewMaterialVersion(application, content),
    workingRevision,
    action: "save_content",
    reason: null,
  } as const;
};

const prepareRevisionPublication = (
  application: IntakeApplication,
  workingRevision: WorkingRevision | null,
) => {
  if (!workingRevision) {
    return invalidIntakeChange("revision_unavailable");
  }
  const problem = revisionPublicationProblem(application, workingRevision);
  if (problem) {
    return invalidIntakeChange(problem);
  }

  const { kind: historyAction, reason, content } = workingRevision;

  return {
    ok: true,
    application: withNewMaterialVersion(application, content),
    workingRevision: null,
    action: historyAction,
    reason,
  } as const;
};

const maxUtcOffsetMs = 14 * 3_600_000;

/**
 * The latest date a withdrawal may name: the current calendar date anywhere on Earth (UTC+14),
 * so a person ahead of the server's time zone can still record "today".
 */
export const latestWithdrawalDate = (recordedAt: string) =>
  new Date(Date.parse(recordedAt) + maxUtcOffsetMs).toISOString().slice(0, 10);

const prepareWithdrawal = (
  application: IntakeApplication,
  workingRevision: WorkingRevision | null,
  change: Extract<IntakeChange, { action: "withdraw" }>,
  author: { userId: string; name: string; recordedAt: string },
  usage: ApplicationUsage,
) => {
  // A commitment must be superseded by a new decision version before the application leaves the round.
  if (usage.hasCommitment) {
    return invalidIntakeChange("application_has_commitment");
  }
  if (change.withdrawnOn > latestWithdrawalDate(author.recordedAt)) {
    return invalidIntakeChange("withdrawal_date_in_future");
  }

  return {
    ok: true,
    application: {
      ...application,
      withdrawal: { withdrawnOn: change.withdrawnOn, reason: change.reason, recorder: author },
    },
    workingRevision,
    action: change.action,
    reason: change.reason,
  } as const;
};

const prepareReinstatement = (
  application: IntakeApplication,
  workingRevision: WorkingRevision | null,
  reason: string,
) => {
  if (!isWithdrawn(application)) {
    return invalidIntakeChange("application_not_withdrawn");
  }
  const { withdrawal: _withdrawal, ...rest } = application;
  const reinstated: IntakeApplication = rest;

  return {
    ok: true,
    application: reinstated,
    workingRevision,
    action: "reinstate",
    reason,
  } as const;
};

export const prepareIntakeChange = (
  application: IntakeApplication,
  workingRevision: WorkingRevision | null,
  change: IntakeChange,
  author: { userId: string; name: string; recordedAt: string },
  usage: ApplicationUsage,
) => {
  const unchanged = {
    ok: true,
    application,
    workingRevision,
    reason: null,
  } as const;

  // A withdrawn case is read-only; reinstatement is its only change.
  if (isWithdrawn(application) && change.action !== "reinstate") {
    return invalidIntakeChange("application_withdrawn");
  }

  switch (change.action) {
    case "save_content":
      return prepareContentSave(application, workingRevision, change.content);

    case "mark_ready":
      if (missingIntakeFields(intakeContent(application)).length) {
        return invalidIntakeChange("incomplete_application");
      }

      return {
        ...unchanged,
        action: change.action,
        application: { ...application, intakeStatus: "ready" },
      } as const;

    case "start_revision":
      if (!canStartIntakeRevision(application, workingRevision)) {
        return invalidIntakeChange("revision_unavailable");
      }

      return {
        ...unchanged,
        action: change.action,
        workingRevision: { kind: change.kind, reason: "", content: intakeContent(application) },
      };

    case "save_revision":
      if (!workingRevision || workingRevision.kind !== change.draft.kind) {
        return invalidIntakeChange("revision_unavailable");
      }

      return {
        ...unchanged,
        action: change.action,
        workingRevision: {
          ...change.draft,
          content: mergeIntakeContent(workingRevision.content, change.draft.content),
        },
      };

    case "publish_revision":
      return prepareRevisionPublication(application, workingRevision);

    case "discard_revision":
      return { ...unchanged, action: change.action, workingRevision: null };

    case "delete":
      if (!canDeleteApplication(application, usage)) {
        return invalidIntakeChange("application_in_use");
      }
      return { ...unchanged, action: change.action };

    case "withdraw":
      return prepareWithdrawal(application, workingRevision, change, author, usage);

    case "reinstate":
      return prepareReinstatement(application, workingRevision, change.reason);

    case "details":
      return {
        ...unchanged,
        action: change.action,
        application: {
          ...application,
          summary: change.summary,
          summaryAuthor:
            change.summary === application.summary ? application.summaryAuthor : author,
        },
      };
  }
};
