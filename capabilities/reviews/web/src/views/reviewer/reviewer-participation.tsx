import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  Form,
  FormActions,
  FormDialog,
  FormTextField,
  RetainedDraftNotice,
  useForm,
} from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Divider } from "@merit/ui/divider";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { Link } from "@merit/ui/link";
import { PageHeader } from "@merit/ui/page-header";
import { Panel } from "@merit/ui/panel";
import { Text } from "@merit/ui/text";

import { RetainedDraft } from "./reviewer-draft-form";
import { ReviewerFeedback, type ReviewerWork } from "./reviewer-feedback";
import styles from "./reviewer.module.css";

export const ReviewerParticipation = ({
  work,
  heading,
  expired,
  retainedReport,
  retainedDraftRef,
  onAccepted,
  onDecline,
  onConflict,
}: {
  work: ReviewerWork;
  heading: RefObject<HTMLHeadingElement | null>;
  expired: boolean;
  retainedReport: ReactNode;
  retainedDraftRef: RefObject<HTMLElement | null>;
  onAccepted: () => void;
  onDecline: () => void;
  onConflict: () => void;
}) => {
  const { t } = useTranslation("reviewer");
  const assignment = work.page.assignment;
  const invited = work.canRespond("accept");
  const ended = ["cancelled", "declined"].includes(assignment.status);
  const statusTitleKey =
    assignment.status === "invited" ? "invitation" : (`status.${assignment.status}` as const);
  const title = t(expired ? "invitationState.expired" : statusTitleKey);
  return (
    <Panel as="section" padding={6} aria-label={title}>
      <PageHeader
        density="compact"
        kicker={assignment.organization}
        title={title}
        headingRef={heading}
      />
      <Stack gap={5}>
        <Stack gap={3}>
          <div>
            <Text as="p" variant="emphasis">
              {assignment.applicationTitle}
            </Text>
            <Text as="p" variant="supporting">
              {assignment.applicant}
            </Text>
          </div>
          <Text as="p" variant="supporting">
            {invited ? (
              t("invitedBy", { name: assignment.managerName })
            ) : (
              <Link href={`mailto:${assignment.managerEmail}`}>
                {t("contactManager", { name: assignment.managerName })}
              </Link>
            )}
          </Text>
          {invited && <InvitationInstructions dueDate={assignment.dueDate} />}
          {expired && <p>{t("expired")}</p>}
          {ended && <p>{t("ended")}</p>}
          {assignment.status === "conflict" && (
            <>
              <p>{t("paused")}</p>
              {assignment.conflict && (
                <DescriptionList>
                  <DescriptionListItem label={t("reportedConflict")}>
                    <Reading as="p">{assignment.conflict}</Reading>
                  </DescriptionListItem>
                </DescriptionList>
              )}
            </>
          )}
        </Stack>
        {work.busy && (
          <div role="status">
            <Text as="p" variant="supporting">
              {t("working")}
            </Text>
          </div>
        )}
        <ReviewerFeedback work={work} />
        <RetainedDraft work={work} heading={heading} noticeRef={retainedDraftRef} />
        {retainedReport}
        {invited && !work.needsAssignmentRead && (
          <ParticipationActions
            work={work}
            canDecline={work.canRespond("decline")}
            onAccepted={onAccepted}
            onDecline={onDecline}
            onConflict={onConflict}
          />
        )}
      </Stack>
    </Panel>
  );
};

const InvitationInstructions = ({
  dueDate,
}: Pick<ReviewerWork["page"]["assignment"], "dueDate">) => {
  const { t } = useTranslation("reviewer");
  const format = useFormat();

  return (
    <>
      <p className={styles.responseDate}>
        {dueDate ? t("dueOn", { date: format.calendarDate(dueDate) }) : t("noDue")}
      </p>
      <p>{t("invitationTask")}</p>
    </>
  );
};

const ParticipationActions = ({
  work,
  canDecline,
  onAccepted,
  onDecline,
  onConflict,
}: {
  work: ReviewerWork;
  canDecline: boolean;
  onAccepted: () => void;
  onDecline: () => void;
  onConflict: () => void;
}) => {
  const { t } = useTranslation("reviewer");

  const accept = async () => {
    if (await work.respond("accept", "")) {
      onAccepted();
    }
  };

  return (
    <Stack gap={4}>
      <Divider spacing={4} />
      <Inline>
        <Button
          aria-busy={work.busy}
          aria-disabled={work.busy}
          onPress={work.busy ? undefined : () => void accept()}
        >
          {t("accept")}
        </Button>
        {canDecline && (
          <Button variant="secondary" isDisabled={work.busy} onPress={onDecline}>
            {t("decline")}
          </Button>
        )}
        <Button variant="quiet" isDisabled={work.busy} onPress={onConflict}>
          {t("conflict")}
        </Button>
      </Inline>
    </Stack>
  );
};

export const useConflictReport = (
  work: ReviewerWork,
  heading: RefObject<HTMLHeadingElement | null>,
) => {
  const { t } = useTranslation("reviewer");
  const [open, setOpen] = useState(false);
  const { form, submission } = useForm({
    defaultValues: { note: "" },
    schema: z.object({ note: z.string().trim().min(1, t("conflictRequired")).max(2000) }),
    onSubmit: async ({ note }) => {
      if (await work.respond("report_conflict", note)) {
        form.reset();
        setOpen(false);
      }
      return null;
    },
    submitErrorMessage: t("unavailable"),
  });
  const retained = !work.canRespond("report_conflict") && (
    <form.Subscribe selector={(state) => state.values.note}>
      {(note) =>
        note.trim() && (
          <RetainedDraftNotice
            autoFocus
            title={t("unsavedConflictReport")}
            message={t("reportUnavailable")}
            textToCopy={note}
            onDiscard={() => {
              form.reset();
              if (open) {
                setOpen(false);
              } else {
                heading.current?.focus();
              }
            }}
          >
            {note}
          </RetainedDraftNotice>
        )
      }
    </form.Subscribe>
  );
  return { form, submission, retained, open, setOpen };
};

export const ConflictDialog = ({
  work,
  report,
}: {
  work: ReviewerWork;
  report: ReturnType<typeof useConflictReport>;
}) => {
  const { t } = useTranslation("reviewer");
  const { form, submission, retained, open: isOpen, setOpen: onOpenChange } = report;
  const errorKey = work.error;
  const status = {
    ...submission,
    isSubmitting: submission.isSubmitting || work.busy,
    error: errorKey ? t(errorKey) : submission.error,
  };
  return (
    <FormDialog
      title={t("conflict")}
      context={work.page.assignment.applicationTitle}
      trigger={null}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissDisabled={status.isSubmitting}
    >
      {retained || (
        <Form
          label={t("conflict")}
          submission={status}
          actions={
            <FormActions
              submission={status}
              onCancel={() => onOpenChange(false)}
              cancelLabel={t("close")}
              submitLabel={t("report")}
              submittingLabel={t("working")}
            />
          }
        >
          <p>{t("conflictEffect")}</p>
          <form.Field name="note">
            {(field) => (
              <FormTextField
                field={field}
                label={t("conflictNote")}
                isRequired
                multiline
                rows={3}
                maxLength={2000}
              />
            )}
          </form.Field>
        </Form>
      )}
    </FormDialog>
  );
};

export const useAcceptedReviewFocus = (
  assessmentVisible: boolean,
  heading: RefObject<HTMLHeadingElement | null>,
) => {
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!accepted || !assessmentVisible) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      setAccepted(false);
      if (document.activeElement === document.body) {
        heading.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [accepted, assessmentVisible, heading]);

  return () => setAccepted(true);
};
