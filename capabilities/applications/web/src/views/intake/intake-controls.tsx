import { type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { intakeContent } from "@merit/applications/domain";
import { useFormat } from "@merit/i18n/format";
import { parseMoney } from "@merit/money";
import { Attribution } from "@merit/ui/attribution";
import { Badge } from "@merit/ui/badge";
import { Button } from "@merit/ui/button";
import { DialogContent, ModalDialog } from "@merit/ui/dialog";
import { Divider } from "@merit/ui/divider";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { SectionHeader } from "@merit/ui/section-header";
import { Section, Sections } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";

import type { ApplicationIntakeController } from "../../controllers/intake/use-application-intake";
import styles from "./application-intake.module.css";
import { intakeError } from "./messages";
import { SnapshotPdfList } from "./submitted-pdf/submitted-pdf-reference";

type IntakeControlsProps = {
  intake: Pick<
    ApplicationIntakeController,
    | "application"
    | "withdrawn"
    | "preparing"
    | "section"
    | "ready"
    | "unsavedContent"
    | "workingRevision"
    | "missingFields"
    | "pending"
    | "markReady"
    | "publishRevision"
    | "setConfirmation"
    | "confirmation"
    | "error"
  >;
  headingActions?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  /** The submission the controls prepare, such as its answers or the open editor. */
  children?: ReactNode;
};

/**
 * The applicant submission while it is prepared: its section header carries the preparation
 * status and actions, then the task's feedback, then `children`.
 */
export const IntakeControls = ({
  intake,
  headingActions,
  headingRef,
  children,
}: IntakeControlsProps) => {
  const { t } = useTranslation("applicationIntake");
  const { preparing, section, unsavedContent } = intake;
  if (intake.withdrawn) {
    return (
      <Section title={t("workspace.submission")} actions={headingActions} headingRef={headingRef}>
        <Stack gap={6}>
          <Stack gap={3}>
            <ReinstateStatus intake={intake} />
            <IntakeTaskFeedback intake={intake} />
          </Stack>
          {children}
        </Stack>
      </Section>
    );
  }
  const working = intake.workingRevision;
  const editingContent = section !== null && section !== "details";
  const missing = intake.missingFields;

  return (
    <Section
      title={t("workspace.submission")}
      headingRef={headingRef}
      actions={
        <div className={styles.heading}>
          <IntakeStatus
            preparing={preparing}
            workingRevision={working}
            unsavedContent={unsavedContent}
          />
          <div className={styles.actions}>
            {headingActions}
            {!editingContent &&
              (preparing ? (
                <Button
                  variant="secondary"
                  isDisabled={
                    !intake.ready || intake.pending || missing.length > 0 || unsavedContent
                  }
                  onPress={() => void intake.markReady()}
                >
                  {t("intake.markReady")}
                </Button>
              ) : (
                working && (
                  <Button
                    variant="secondary"
                    isDisabled={!intake.ready || intake.pending || unsavedContent}
                    onPress={() => void intake.publishRevision()}
                  >
                    {t("intake.recordRevision")}
                  </Button>
                )
              ))}
          </div>
        </div>
      }
    >
      <Stack gap={6}>
        <PreparationNotes intake={intake} editingContent={editingContent} />
        {children}
      </Stack>
    </Section>
  );
};

const missingFieldLabels = {
  title: "intake.projectTitle",
  applicant: "intake.applicant",
  requested: "intake.requested",
  answers: "intake.material",
} as const;

/**
 * What the person preparing the submission should know before its content: a failed task, the
 * fields still missing, the working revision, and unsaved content. Renders nothing when there is
 * none, so the content keeps its place under the header.
 */
const PreparationNotes = ({
  intake,
  editingContent,
}: {
  intake: IntakeControlsProps["intake"];
  editingContent: boolean;
}) => {
  const { t } = useTranslation("applicationIntake");
  const error = !intake.confirmation && intakeError(t, intake.error);
  const missing = intake.preparing && !editingContent ? intake.missingFields : [];
  const working = intake.workingRevision;
  const unsaved = intake.unsavedContent && !editingContent;
  if (!error && missing.length === 0 && !working && !unsaved) {
    return null;
  }

  return (
    <Stack gap={3}>
      <IntakeTaskFeedback intake={intake} />
      {missing.length > 0 && (
        <Text as="p" variant="caption">
          {t("intake.missing", {
            fields: missing.map((field) => t(missingFieldLabels[field])).join(", "),
          })}
        </Text>
      )}
      {working && (
        <RevisionPreview
          application={intake.application}
          working={working}
          editingContent={editingContent}
        />
      )}
      {unsaved && (
        <Text as="p" variant="caption">
          {t("intake.unsavedContent")}
        </Text>
      )}
    </Stack>
  );
};

const ReinstateStatus = ({
  intake,
}: {
  intake: Pick<ApplicationIntakeController, "application" | "pending" | "setConfirmation">;
}) => {
  const { t } = useTranslation("applicationIntake");

  return (
    <WithdrawalStatus
      application={intake.application}
      action={
        <Button
          variant="secondary"
          isDisabled={intake.pending}
          onPress={() => intake.setConfirmation("reinstate")}
        >
          {t("intake.reinstate")}
        </Button>
      }
    />
  );
};

/** The retained facts of a withdrawal, with the one action allowed while withdrawn. */
export const WithdrawalStatus = ({
  application,
  action,
}: {
  application: ApplicationIntakeController["application"];
  action?: ReactNode;
}) => {
  const { t } = useTranslation("applicationIntake");
  const { calendarDate } = useFormat();
  const withdrawal = application.withdrawal;
  if (!withdrawal) {
    return null;
  }

  return (
    <Stack gap={4}>
      <Divider spacing={4} />
      <section aria-label={t("intake.withdrawn")}>
        <SectionHeader
          level={3}
          title={t("intake.withdrawnOn", { date: calendarDate(withdrawal.withdrawnOn) })}
          aside={action}
        />
        <Stack gap={3}>
          <Attribution actor={withdrawal.recorder.name} />
          <Reading as="p">{withdrawal.reason}</Reading>
        </Stack>
      </section>
      <Divider spacing={4} />
    </Stack>
  );
};

type StatusState = Partial<
  Pick<ApplicationIntakeController, "preparing" | "workingRevision" | "unsavedContent">
>;

const IntakeStatus = ({ preparing, workingRevision, unsavedContent }: StatusState) => {
  const { t } = useTranslation("applicationIntake");
  const status = workingRevision
    ? workingRevision.kind === "correction"
      ? "intake.workingCorrection"
      : "intake.workingRevision"
    : preparing
      ? "intake.preparing"
      : "intake.ready";

  return (
    <div className={styles.status}>
      <Badge appearance="plain">{t(status)}</Badge>
      {unsavedContent && <Badge>{t("intake.unsaved")}</Badge>}
    </div>
  );
};

const RevisionPreview = ({
  application,
  working,
  editingContent,
}: {
  application: ApplicationIntakeController["application"];
  working: NonNullable<ApplicationIntakeController["workingRevision"]>;
  editingContent: boolean;
}) => {
  const { t } = useTranslation("applicationIntake");
  const { money } = useFormat();
  const preview = editingContent ? intakeContent(application) : working.content;
  const previewAmount = preview.requested ? parseMoney(preview.requested) : null;

  return (
    <Inline gap={3} justify="between">
      <Text as="p" variant="caption">
        {t("intake.currentVersionUnchanged", { version: application.version })}
      </Text>
      <ModalDialog
        title={t(editingContent ? "intake.currentSubmission" : "intake.previewRevision")}
        trigger={
          <Button variant="quiet">
            {t(editingContent ? "intake.viewCurrentSubmission" : "intake.previewRevision")}
          </Button>
        }
      >
        <DialogContent reading>
          <Reading prose={false}>
            <Sections>
              <Section title={preview.title}>
                <p>{preview.applicant}</p>
                <p>
                  {previewAmount?.ok
                    ? t("applications.requestAmount", { amount: money(previewAmount.value) })
                    : t("intake.unknownAmount")}
                </p>
                {preview.projectPeriod && (
                  <p>
                    {t("evidence.projectPeriod")}: {preview.projectPeriod}
                  </p>
                )}
              </Section>
              {preview.answers.map((answer, index) => (
                <Section key={index} title={answer.question}>
                  <p>{answer.response}</p>
                </Section>
              ))}
              {Boolean(preview.pdfs?.length) && (
                <Section title={t("pdfs.title")}>
                  <SnapshotPdfList pdfs={preview.pdfs ?? []} />
                </Section>
              )}
              {!editingContent && (
                <Section title={t("intake.reason")}>
                  <p>{working.reason || t("intake.reasonHint")}</p>
                </Section>
              )}
            </Sections>
          </Reading>
        </DialogContent>
      </ModalDialog>
    </Inline>
  );
};

const IntakeTaskFeedback = ({
  intake,
}: {
  intake: Pick<ApplicationIntakeController, "confirmation" | "error">;
}) => {
  const { t } = useTranslation("applicationIntake");
  const error = !intake.confirmation && intakeError(t, intake.error);

  return error ? (
    <Notice appearance="inline" tone="danger" role="alert">
      {error}
    </Notice>
  ) : null;
};
