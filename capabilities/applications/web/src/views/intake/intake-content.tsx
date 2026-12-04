import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import type { ApplicationPdf, IntakeApplication } from "@merit/applications/domain";
import { parseMoney } from "@merit/money";
import { Attribution } from "@merit/ui/attribution";
import { Disclosure } from "@merit/ui/disclosure";
import { Reading, Stack } from "@merit/ui/layout";
import { PanelSection } from "@merit/ui/panel-section";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";

import type { IntakeActivity, IntakeData } from "../../contracts/intake";
import type { IntakeSection } from "../../controllers/intake/intake-state";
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
        <IntakePresentation {...props}>
          {(content) =>
            props.children({
              ...content,
              evidence: (
                <>
                  {content.evidence}
                  {props.session?.data.state.workingRevision && (
                    <SavedWorkingRevision
                      application={props.application}
                      revision={props.session.data.state.workingRevision}
                    />
                  )}
                </>
              ),
            })
          }
        </IntakePresentation>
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
}: Props & { intakeEditing?: ApplicationIntakeController }) => {
  const { t } = useTranslation("applicationIntake");
  const intakeTitle = useRef<HTMLSpanElement>(null);
  const intakeTriggers = useRef<Partial<Record<IntakeSection, HTMLButtonElement | null>>>({});

  // Return focus to the closed section's trigger once React has committed it. An editor that saved
  // closes only after its save and refresh finish, when the section may already be closed, so the
  // request is state (it always commits a render) and names the last section that was open. Focus
  // moves only if it fell to the page when the editor closed, not if the person moved it meanwhile.
  const restoreSection = useRef<IntakeSection | null>(null);
  const lastSection = useRef<IntakeSection | null>(null);
  const [, setRestoreRequests] = useState(0);
  const editingSection = intakeEditing?.section;
  useEffect(() => {
    if (editingSection) {
      lastSection.current = editingSection;
    }
  }, [editingSection]);
  useEffect(() => {
    if (!restoreSection.current || editingSection) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const previous = restoreSection.current;
      restoreSection.current = null;
      if (document.activeElement !== document.body) {
        return;
      }
      if (previous === "title") {
        intakeTitle.current?.focus();
      } else if (previous) {
        // A discarded retained draft removes its trigger; the title is the stable place to land.
        (intakeTriggers.current[previous] ?? intakeTitle.current)?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  const closeIntake = () => {
    restoreSection.current = intakeEditing?.section ?? lastSection.current;
    setRestoreRequests((count) => count + 1);
    intakeEditing?.close();
  };

  const overview = (
    <>
      <IntakeMetadata
        application={application}
        intakeEditing={intakeEditing}
        onClose={closeIntake}
        triggerRef={(element) => {
          intakeTriggers.current.metadata = element;
        }}
      />
      <StaffSummary
        application={application}
        intakeEditing={intakeEditing}
        onClose={closeIntake}
        triggerRef={(element) => {
          intakeTriggers.current.details = element;
        }}
      />
    </>
  );
  const evidence = (
    <ApplicantSubmission
      application={application}
      intakeEditing={intakeEditing}
      onClose={closeIntake}
      onReveal={revealIntake}
      triggerRef={(element) => {
        intakeTriggers.current.content = element;
      }}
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
    <PanelSection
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
    </PanelSection>
  );
};

const StaffSummary = ({ application, intakeEditing, onClose, triggerRef }: SectionProps) => {
  const { t } = useTranslation("applicationIntake");

  return intakeEditing?.section === "details" ? (
    <section aria-label={t("intake.staffSummary")}>
      <IntakeForm editor={intakeEditing.editor} onClose={onClose} />
    </section>
  ) : application.summary ? (
    <PanelSection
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
    </PanelSection>
  ) : (
    intakeEditing && (
      <IntakeSectionEditButton
        intake={intakeEditing}
        hasSummary={false}
        section="details"
        triggerRef={triggerRef}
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
}: SectionProps & { onReveal: () => void }) => {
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

  return (
    <div className={styles.document}>
      {intakeEditing ? (
        <IntakeControls intake={intakeEditing} headingActions={actions} />
      ) : (
        <>
          <SectionHeader title={t("workspace.submission")} aside={actions} />
          {application.withdrawal && <WithdrawalStatus application={application} />}
        </>
      )}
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
    </div>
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
