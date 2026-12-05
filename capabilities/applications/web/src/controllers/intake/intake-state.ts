import type { z } from "zod";

import {
  canEditIntakeContent,
  canStartIntakeRevision,
  canDeleteApplication,
  isWithdrawn,
  intakeContent,
  intakeContentSchema,
  type IntakeApplication,
  type ApplicationUsage,
  type IntakeChange,
  type WorkingRevision,
} from "@merit/applications/domain";

import type { CurrentIntake, IntakeFailure } from "../../contracts/intake";
import type { intakeStorage } from "./storage";

export type IntakeDraft = z.infer<typeof intakeStorage>;

export type IntakeSnapshot = IntakeDraft["baseline"];

export type IntakeValues = {
  [S in IntakeDraft["section"]]: Extract<IntakeDraft, { section: S }>["value"];
};

export type IntakeSection = Exclude<IntakeDraft["section"], "reason">;

export type SectionDraft<S extends keyof IntakeValues> = Omit<IntakeDraft, "section" | "value"> & {
  section: S;
  value: IntakeValues[S];
};

export const intakeSnapshot = (
  application: IntakeApplication,
  working: WorkingRevision | null,
): IntakeSnapshot => ({
  content: working?.content ?? intakeContent(application),
  reason: working?.reason ?? "",
  contactId: application.contactId ?? null,
  summary: application.summary,
});

export const sectionValues = <S extends keyof IntakeValues>(
  section: S,
  snapshot: IntakeSnapshot,
): IntakeValues[S] => {
  const values: IntakeValues = {
    title: { title: snapshot.content.title },
    metadata: {
      applicant: snapshot.content.applicant,
      requested: snapshot.content.requested,
      projectPeriod: snapshot.content.projectPeriod ?? "",
      contactId: snapshot.contactId,
    },
    content: { answers: snapshot.content.answers, pdfs: snapshot.content.pdfs },
    details: { summary: snapshot.summary },
    reason: { reason: snapshot.reason },
  };

  return values[section];
};

export const newIntakeDraft = <S extends keyof IntakeValues>(
  section: S,
  baseline: IntakeSnapshot,
  revision: number,
): SectionDraft<S> => ({
  section,
  baseline,
  revision,
  value: structuredClone(sectionValues(section, baseline)),
});

export const buildIntakeDraft = (
  section: keyof IntakeValues,
  baseline: IntakeSnapshot,
  revision: number,
): IntakeDraft => {
  switch (section) {
    case "title":
      return newIntakeDraft("title", baseline, revision);
    case "metadata":
      return newIntakeDraft("metadata", baseline, revision);
    case "content":
      return newIntakeDraft("content", baseline, revision);
    case "details":
      return newIntakeDraft("details", baseline, revision);
    case "reason":
      return newIntakeDraft("reason", baseline, revision);
  }
};

export const intakeDraftChanged = (draft: IntakeDraft | undefined) =>
  Boolean(
    draft &&
    JSON.stringify(draft.value) !== JSON.stringify(sectionValues(draft.section, draft.baseline)),
  );

const comparable = (field: string, value: unknown) => {
  if (field === "requested") {
    const parsed = intakeContentSchema.shape.requested.safeParse(value);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return JSON.stringify(value);
};

// Lists of submitted answers and PDFs are each edited as an ordered field.
const changedFields = <S extends keyof IntakeValues>(draft: SectionDraft<S>) => {
  const original = sectionValues(draft.section, draft.baseline);
  const changes: Partial<IntakeValues[S]> = {};
  for (const field in draft.value) {
    if (comparable(field, original[field]) !== comparable(field, draft.value[field])) {
      changes[field] = draft.value[field];
    }
  }
  return changes;
};

export const reconcileIntake = <D extends IntakeDraft>(
  draft: D,
  latest: IntakeSnapshot,
  revision: number,
): D => ({
  ...draft,
  baseline: latest,
  revision,
  value: { ...sectionValues(draft.section, latest), ...changedFields(draft) },
});

export const intakeChange = (
  draft: Exclude<IntakeDraft, SectionDraft<"reason">>,
  working: WorkingRevision | null,
  reason: string,
): IntakeChange => {
  if (draft.section === "details") {
    return { action: "details", summary: draft.value.summary };
  }

  const content =
    draft.section === "metadata"
      ? {
          applicant: draft.value.applicant,
          requested: draft.value.requested,
          ...(draft.value.projectPeriod !== (draft.baseline.content.projectPeriod ?? "")
            ? { projectPeriod: draft.value.projectPeriod }
            : {}),
        }
      : draft.section === "content"
        ? intakeContentSchema.pick({ answers: true, pdfs: true }).parse(draft.value)
        : draft.value;
  const contact =
    draft.section === "metadata" && draft.value.contactId !== undefined
      ? { contactId: draft.value.contactId }
      : {};

  return working
    ? { action: "save_revision", draft: { kind: working.kind, content, reason }, ...contact }
    : { action: "save_content", content, ...contact };
};

const overlappingEdits = <S extends keyof IntakeValues>(
  draft: SectionDraft<S>,
  latest: IntakeSnapshot,
) => {
  const original = sectionValues(draft.section, draft.baseline);
  const saved = sectionValues(draft.section, latest);
  const changes = changedFields(draft);
  for (const field in changes) {
    const current = comparable(field, saved[field]);
    if (
      current !== comparable(field, original[field]) &&
      current !== comparable(field, changes[field])
    ) {
      return true;
    }
  }
  return false;
};

export const intakeDraftConflict = (
  {
    draft,
    reasonDraft,
    latest,
  }: { draft?: IntakeDraft; reasonDraft?: IntakeDraft; latest: IntakeSnapshot },
  { revision, workingRevision, workingRevisionStart }: CurrentIntake["state"],
) => {
  const targetStart = workingRevision ? workingRevisionStart : 0;
  return Boolean(
    draft &&
    draft.section !== "details" &&
    [draft, reasonDraft].some(
      (part) =>
        part &&
        (part.section !== "reason" || intakeDraftChanged(part)) &&
        part.revision !== revision &&
        (part.revision > revision ||
          targetStart === undefined ||
          part.revision < targetStart ||
          overlappingEdits(part, latest)),
    ),
  );
};

export const intakeDraftCommand = (
  draft: IntakeDraft,
  { application, state }: CurrentIntake,
  reasonDraft?: IntakeDraft,
  replaceRevision?: number,
): { status: "ok"; change: IntakeChange; revision: number } | IntakeFailure => {
  const { workingRevision: working, revision } = state;
  if (draft.section === "reason") {
    return { status: "invalid", error: "invalid_application" };
  }
  if (draft.section === "details") {
    return { status: "ok", change: intakeChange(draft, working, ""), revision: draft.revision };
  }
  if (!canEditIntakeContent(application, working)) {
    return { status: "invalid", error: "revision_unavailable" };
  }
  const latest = intakeSnapshot(application, working);
  if (
    replaceRevision === undefined
      ? intakeDraftConflict({ draft, reasonDraft, latest }, state)
      : replaceRevision !== revision
  ) {
    return { status: "conflict" };
  }
  const current = reconcileIntake(draft, latest, revision);
  const mergedReason =
    reasonDraft?.section === "reason"
      ? reconcileIntake(reasonDraft, latest, revision).value.reason
      : latest.reason;
  return { status: "ok", change: intakeChange(current, working, mergedReason), revision };
};

export const intakeRenameCommand = (
  application: Pick<IntakeApplication, "intakeStatus" | "withdrawal">,
  working: WorkingRevision | null,
  title: string,
): IntakeChange | null => {
  if (application.intakeStatus === "in_preparation") {
    return { action: "save_content", content: { title } };
  }
  return canStartIntakeRevision(application, working)
    ? { action: "start_revision", kind: "correction" }
    : null;
};

export type IntakeConfirmation = "delete" | "discard_revision" | "withdraw" | "reinstate";

/** The values a confirmation dialog collects before its command can be sent. */
export type IntakeConfirmationValues = { withdrawnOn?: string; reason?: string };

export const intakeConfirmationChange = (
  action: IntakeConfirmation,
  values: IntakeConfirmationValues = {},
): IntakeChange | null => {
  switch (action) {
    case "delete":
    case "discard_revision":
      return { action };
    case "withdraw":
      return values.withdrawnOn && values.reason
        ? { action, withdrawnOn: values.withdrawnOn, reason: values.reason.trim() }
        : null;
    case "reinstate":
      return values.reason ? { action, reason: values.reason.trim() } : null;
  }
};

export const intakeMenuActions = (
  application: Pick<IntakeApplication, "intakeStatus" | "withdrawal">,
  working: WorkingRevision | null,
  hasTitleDraft: boolean,
  usage: ApplicationUsage,
) =>
  // A withdrawn case is read-only; reinstating it is offered by its status area.
  isWithdrawn(application)
    ? []
    : [
        ...(hasTitleDraft ? ["title" as const] : []),
        ...(canStartIntakeRevision(application, working) ? ["start_revision" as const] : []),
        ...(working
          ? ["discard_revision" as const]
          : canStartIntakeRevision(application, working)
            ? ["correct" as const]
            : []),
        "withdraw" as const,
        ...(canDeleteApplication(application, usage) ? ["delete" as const] : []),
      ];
