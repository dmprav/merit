import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import type { ApplicationPdf, IntakeApplication } from "@merit/applications/domain";
import { parseMoney } from "@merit/money";
import { Attribution } from "@merit/ui/attribution";
import { Disclosure } from "@merit/ui/disclosure";
import { Reading, Stack } from "@merit/ui/layout";
import { Section } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";

import type { IntakeActivity, IntakeData } from "../../contracts/intake";
import {
  useApplicationIntake,
  type ApplicationIntakeController,
} from "../../controllers/intake/use-application-intake";
import {
  IntakeControls,
  IntakeSectionEditButton,
  IntakeFeedback,
  useIntakeRefreshToast,
  IntakeTitle,
  WithdrawalStatus,
  intakeMenuItems,
} from "./application-intake";
import { ApplicationContact } from "./details/application-contact";
import { ApplicationDetails } from "./details/application-details";
import { IntakeForm } from "./forms/intake-form";
import styles from "./intake-content.module.css";
import { useIntakeFocusRestore } from "./intake-focus";
import { SubmissionAnswers } from "./submission-answers";
import { ManagerPdfAddress, SnapshotPdfList } from "./submitted-pdf/submitted-pdf-reference";

export type IntakeSession = { data: IntakeData; onDeleted: () => Promise<void> };

type IntakeContent = {
  title: ReactNode;
  overview: ReactNode;
  evidence: ReactNode;
  referencePdfs: readonly ApplicationPdf[];
  details: ReactNode;
  feedback: ReactNode;
  menu: {
    items: { id: string; label: string }[];
    disabled: boolean;
    onAction: (action: string) => void;
  };
};

type Props = {
  readOnly?: boolean;
  application: IntakeApplication;
  session?: IntakeSession & { activity: IntakeActivity };
  onReveal: () => void;
  children: (content: IntakeContent) => ReactNode;
};

/** Owns intake editing and presentation; the workspace only arranges its content. */
export const ApplicationIntake = (props: Props) =>
  props.session ? (
    <ManagerPdfAddress
      value={{
        workspaceSlug: props.session.data.workspaceSlug,
        applicationId: props.session.data.publicId,
      }}
    >
      {props.readOnly ? (
        <IntakePresentation
          {...props}
          savedRevision={
            props.session.data.state.workingRevision && (
              <SavedWorkingRevision
                application={props.application}
                revision={props.session.data.state.workingRevision}
              />
            )
          }
        />
      ) : (
        <EditableIntake {...props} session={props.session} />
      )}
    </ManagerPdfAddress>
  ) : (
    <IntakePresentation {...props} />
  );

const EditableIntake = (props: Props & { session: NonNullable<Props["session"]> }) => {
  const intakeEditing = useApplicationIntake({ application: props.application, ...props.session });
  useIntakeRefreshToast(intakeEditing);
  return <IntakePresentation {...props} intakeEditing={intakeEditing} />;
};

const IntakePresentation = ({
  application,
  onReveal: revealIntake,
  children,
  intakeEditing,
  savedRevision,
}: Props & { intakeEditing?: ApplicationIntakeController; savedRevision?: ReactNode }) => {
  const { t } = useTranslation("applicationIntake");
  const editingSection = intakeEditing?.section;
  const { intakeTitle, submissionHeading, setTrigger, requestFocusRestore } =
    useIntakeFocusRestore(editingSection);

  const closeIntake = () => {
    requestFocusRestore();
    intakeEditing?.close();
  };

  const overview = (
    <>
      <IntakeMetadata
        application={application}
        intakeEditing={intakeEditing}
        onClose={closeIntake}
        triggerRef={(element) => setTrigger("metadata", element)}
      />
      <StaffSummary
        application={application}
        intakeEditing={intakeEditing}
        onClose={closeIntake}
        triggerRef={(element) => setTrigger("details", element)}
      />
    </>
  );
  const evidence = (
    <ApplicantSubmission
      application={application}
      intakeEditing={intakeEditing}
      onClose={closeIntake}
      onReveal={revealIntake}
      headingRef={submissionHeading}
      triggerRef={(element) => setTrigger("content", element)}
      savedRevision={savedRevision}
    />
  );

  const workingPdfs =
    editingSection === "content" && intakeEditing?.workingRevision
      ? intakeEditing.workingRevision.content.pdfs
      : application.submission?.pdfs;
  const draft = intakeEditing?.editor.draft;
  return children({
    title: intakeEditing ? (
      <IntakeTitle intake={intakeEditing} titleRef={intakeTitle} onReveal={revealIntake} />
    ) : (
      application.title
    ),
    overview,
    evidence,
    referencePdfs:
      (draft?.section === "content" ? (draft.value.pdfs ?? workingPdfs) : workingPdfs) ?? [],
    details: (
      <div className={styles.document}>
        <ApplicationDetails application={application} />
      </div>
    ),
    feedback: intakeEditing && <IntakeFeedback intake={intakeEditing} />,
    menu: {
      items: intakeEditing ? intakeMenuItems(intakeEditing.menuActions, t) : [],
      disabled: Boolean(intakeEditing?.pending),
      onAction: (action) => intakeAction(intakeEditing, revealIntake, action),
    },
  });
};

const SavedWorkingRevision = ({
  revision,
  application,
}: {
  revision: NonNullable<IntakeData["state"]["workingRevision"]>;
  application: IntakeApplication;
}) => {
  const { t } = useTranslation("applicationIntake");
  const { content, reason, kind } = revision;
  const requested = parseMoney(content.requested);
  return (
    <Disclosure
      title={t(kind === "correction" ? "intake.workingCorrection" : "intake.workingRevision")}
    >
      <Stack gap={3}>
        <Text variant="emphasis">{content.title}</Text>
        <ApplicationDetails
          application={{
            requested: requested.ok ? requested.value : null,
            submission: {
              ...application.submission,
              version: application.version,
              organization: content.applicant,
              projectPeriod: content.projectPeriod,
              answers: content.answers,
            },
          }}
        />
        {reason && <Reading as="p">{reason}</Reading>}
        <SubmissionAnswers answers={content.answers} />
        <SnapshotPdfList pdfs={content.pdfs ?? application.submission?.pdfs ?? []} />
      </Stack>
    </Disclosure>
  );
};

type SectionProps = {
  application: IntakeApplication;
  intakeEditing?: ApplicationIntakeController;
  onClose: () => void;
  triggerRef: Ref<HTMLButtonElement>;
};

const IntakeMetadata = ({ application, intakeEditing, onClose, triggerRef }: SectionProps) => {
  const { t } = useTranslation("applicationIntake");
  const mode = intakeEditing?.metadataEditing;
  const contact = mode?.kind === "contact" ? mode : null;

  return contact ? (
    <ApplicationContact
      key={contact.publicId}
      application={application}
      data={contact.data}
      revision={contact.revision}
      isDisabled={Boolean(intakeEditing?.pending)}
    />
  ) : (
    <Section
      title={t("workspace.details")}
      actions={
        intakeEditing && (
          <IntakeSectionEditButton
            intake={intakeEditing}
            hasSummary={Boolean(application.summary)}
            section="metadata"
            triggerRef={triggerRef}
          />
        )
      }
    >
      {intakeEditing?.section === "metadata" ? (
        <IntakeForm editor={intakeEditing.editor} onClose={onClose} />
      ) : (
        <ApplicationDetails application={application} />
      )}
    </Section>
  );
};

const StaffSummary = ({ application, intakeEditing, onClose, triggerRef }: SectionProps) => {
  const { t } = useTranslation("applicationIntake");

  return intakeEditing?.section === "details" ? (
    <section aria-label={t("intake.staffSummary")}>
      <IntakeForm editor={intakeEditing.editor} onClose={onClose} />
    </section>
  ) : application.summary ? (
    <Section
      title={t("intake.staffSummary")}
      actions={
        intakeEditing && (
          <IntakeSectionEditButton
            intake={intakeEditing}
            hasSummary
            section="details"
            triggerRef={triggerRef}
          />
        )
      }
    >
      <Stack gap={3}>
        <Reading as="p" prose={false}>
          {application.summary}
        </Reading>
        {application.summaryAuthor && <Attribution actor={application.summaryAuthor.name} />}
      </Stack>
    </Section>
  ) : (
    intakeEditing && (
      // An empty summary keeps its place in the overview, so adding one reads like editing one.
      <Section
        title={t("intake.staffSummary")}
        actions={
          <IntakeSectionEditButton
            intake={intakeEditing}
            hasSummary={false}
            section="details"
            triggerRef={triggerRef}
          />
        }
      />
    )
  );
};

const ApplicantSubmission = ({
  application,
  intakeEditing,
  onClose,
  onReveal,
  triggerRef,
  headingRef,
  savedRevision,
}: SectionProps & {
  onReveal: () => void;
  headingRef: Ref<HTMLHeadingElement>;
  /** A saved working revision shown with the submission while it is read only. */
  savedRevision?: ReactNode;
}) => {
  const { t } = useTranslation("applicationIntake");
  const submission = application.submission;

  const actions = (
    <div className={styles.submissionActions}>
      <Text variant="caption">{t("workspace.version", { version: application.version })}</Text>
      {intakeEditing && (
        <IntakeSectionEditButton
          intake={intakeEditing}
          hasSummary={Boolean(application.summary)}
          section="content"
          triggerRef={triggerRef}
          onReveal={onReveal}
        />
      )}
    </div>
  );

  const body = (
    <>
      {intakeEditing?.section === "title" && (
        <IntakeForm editor={intakeEditing.editor} onClose={onClose} />
      )}
      {intakeEditing?.section === "content" ? (
        <IntakeForm editor={intakeEditing.editor} onClose={onClose} />
      ) : submission ? (
        <SubmissionAnswers answers={submission.answers} />
      ) : (
        <p>{t("evidence.unavailable")}</p>
      )}
      {savedRevision}
    </>
  );

  return intakeEditing ? (
    <IntakeControls intake={intakeEditing} headingActions={actions} headingRef={headingRef}>
      {body}
    </IntakeControls>
  ) : (
    <Section title={t("workspace.submission")} actions={actions}>
      <Stack gap={6}>
        {application.withdrawal && <WithdrawalStatus application={application} />}
        {body}
      </Stack>
    </Section>
  );
};

const intakeAction = (
  intakeEditing: ApplicationIntakeController | undefined,
  revealIntake: () => void,
  action: string,
) => {
  if (!intakeEditing) {
    return;
  }

  if (action === "title") {
    intakeEditing.open("title");
    revealIntake();
  } else if (action === "start_revision" || action === "correct") {
    revealIntake();
    void (action === "correct" ? intakeEditing.startCorrection() : intakeEditing.startRevision());
  } else if (action === "delete" || action === "discard_revision" || action === "withdraw") {
    intakeEditing.setConfirmation(action);
  }
};
