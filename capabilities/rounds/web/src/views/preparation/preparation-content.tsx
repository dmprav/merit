import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { Badge } from "@merit/ui/badge";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Reading, Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { Sections, Section } from "@merit/ui/sections";
import { StatusIndicator } from "@merit/ui/status-indicator";
import { Text } from "@merit/ui/text";
import { CalendarDate } from "@merit/ui/timestamp";
import { showToast } from "@merit/ui/toast";

import type { PreparationData, PreparationRound } from "../../contracts/preparation";
import { isPreparationEnded } from "../../controllers/preparation/drafts";
import {
  hasPreparationDraft,
  type PreparationSection,
} from "../../controllers/preparation/preparation-state";
import styles from "./preparation-content.module.css";
import { RetainedPreparationDraft } from "./retained-preparation-draft";
import {
  BudgetHistory,
  RoundTitle,
  RoundEditButton,
  RoundEditor,
  RoundBudget as RoundBudgetEditor,
  RoundDate,
  RoundManager,
  RoundActions,
  RoundFeedback,
  RoundDeleteConfirmation,
} from "./round-preparation";
import { usePreparationEditing, type PreparationEditing } from "./use-preparation-editing";

export type PreparationSession = { data: PreparationData; onDeleted: () => Promise<void> };

type Content = {
  roundEnded: boolean;
  title: ReactNode;
  actions: ReactNode;
  feedback: ReactNode;
  overview: ReactNode;
  properties: ReactNode;
};

type Props = {
  round: PreparationRound;
  session?: PreparationSession;
  readOnly?: boolean;
  /** Content a screen places first in the overview, in the same width and spacing as its sections. */
  overviewLead?: ReactNode;
  children: (content: Content) => ReactNode;
};

type RetainedDraft = (section: PreparationSection) => ReactNode;

/** Owns round editing and its reading views without exposing editor state to screens. */
export const RoundPreparation = (props: Props) =>
  props.session && !props.readOnly ? (
    <EditablePreparation {...props} session={props.session} />
  ) : (
    <PreparationPresentation {...props} />
  );

const EditablePreparation = (props: Props & { session: PreparationSession }) => {
  const { t } = useTranslation("roundPreparation");
  const titleRef = useRef<HTMLSpanElement>(null);
  const preparation = usePreparationEditing({
    round: props.round,
    data: props.session.data,
    onDeleted: () => {
      showToast({ tone: "success", message: t("preparation.deleted") });
      return props.session.onDeleted();
    },
  });
  if (props.round.endedAt || isPreparationEnded(preparation.error)) {
    const retainedDraft: RetainedDraft = (section) => {
      const draft = preparation.draftFor(section);
      return draft && hasPreparationDraft(draft) ? (
        <RetainedPreparationDraft
          draft={draft}
          preparation={preparation}
          onDiscard={() => {
            preparation.discard(section);
            titleRef.current?.focus();
          }}
        />
      ) : null;
    };

    return (
      <PreparationPresentation
        {...props}
        roundEnded
        readOnlyTitle={
          <span ref={titleRef} tabIndex={-1}>
            {props.round.title}
          </span>
        }
        retainedDraft={retainedDraft}
      />
    );
  }
  return <PreparationPresentation {...props} preparation={preparation} />;
};

type SectionPresentation = {
  round: PreparationRound;
  preparation?: PreparationEditing;
  retainedDraft?: RetainedDraft;
};

const PreparationPresentation = ({
  round,
  children,
  session,
  overviewLead,
  preparation,
  roundEnded: endedBySave,
  readOnlyTitle,
  retainedDraft,
}: Props &
  Omit<SectionPresentation, "round"> & {
    roundEnded?: boolean;
    readOnlyTitle?: ReactNode;
  }) => {
  const roundEnded = Boolean(round.endedAt) || Boolean(endedBySave);
  return children({
    roundEnded,
    title: preparation ? <RoundTitle preparation={preparation} /> : (readOnlyTitle ?? round.title),
    actions: preparation && (
      <RoundActions
        hasApplications={Boolean(preparation.round.applicationCount)}
        pending={preparation.pending || !preparation.ready}
        onDelete={() => preparation.setDeleting(true)}
        triggerRef={preparation.registerMenuTrigger}
      />
    ),
    feedback: preparation ? (
      <>
        <RoundFeedback preparation={preparation} />
        <RoundDeleteConfirmation preparation={preparation} />
      </>
    ) : (
      retainedDraft?.("title")
    ),
    overview: (
      <RoundOverview
        round={round}
        lead={overviewLead}
        preparation={preparation}
        retainedDraft={retainedDraft}
      />
    ),
    properties: (
      <>
        <RoundProperties
          round={round}
          preparation={preparation}
          retainedDraft={retainedDraft}
          roundEnded={roundEnded}
        />
        {roundEnded && session && session.data.state.budgetHistory.length > 0 && (
          <BudgetHistory
            headingLevel={2}
            preparation={{
              budgetHistory: session.data.state.budgetHistory,
              historySource: session.data.historySource,
            }}
          />
        )}
      </>
    ),
  });
};

const RoundOverview = ({
  round,
  lead,
  preparation,
  retainedDraft,
}: SectionPresentation & { lead?: ReactNode }) => {
  const { t } = useTranslation("roundPreparation");

  return (
    <div className={styles.overview}>
      <Sections>
        {lead}
        <Section
          title={t("round.purpose")}
          actions={
            preparation &&
            preparation.editing !== "purpose" && (
              <RoundEditButton preparation={preparation} section="purpose" />
            )
          }
        >
          {preparation?.editing === "purpose" ? (
            <RoundEditor preparation={preparation} section="purpose" />
          ) : (
            <Reading as="p">{round.purpose || t("preparation.purposeUnset")}</Reading>
          )}
          {retainedDraft?.("purpose")}
        </Section>
        <Section
          title={t("round.criteria")}
          actions={
            preparation &&
            preparation.editing !== "criteria" && (
              <RoundEditButton preparation={preparation} section="criteria" />
            )
          }
        >
          {preparation?.editing === "criteria" ? (
            <RoundEditor preparation={preparation} section="criteria" />
          ) : round.criteria.length ? (
            <Stack as="dl" gap={3}>
              {round.criteria.map((criterion, index) => (
                <Stack key={index} gap={1}>
                  <dt>
                    <Reading>
                      <Text variant="emphasis">{criterion.title}</Text>
                    </Reading>
                  </dt>
                  {criterion.description && (
                    <dd>
                      <Reading as="p">{criterion.description}</Reading>
                    </dd>
                  )}
                </Stack>
              ))}
            </Stack>
          ) : (
            <Text as="p" variant="missing">
              {t("round.noCriteria")}
            </Text>
          )}
          {retainedDraft?.("criteria")}
        </Section>
      </Sections>
    </div>
  );
};

const RoundProperties = ({
  round,
  preparation,
  retainedDraft,
  roundEnded,
}: SectionPresentation & { roundEnded: boolean }) => {
  const { t } = useTranslation("roundPreparation");
  const { money } = useFormat();

  return (
    <div className={styles.properties}>
      <DescriptionList layout="rows">
        <DescriptionListItem label={t("round.status")}>
          <Badge>{roundEnded ? t("round.ended") : round.decisionStatus}</Badge>
        </DescriptionListItem>
        <DescriptionListItem label={t("budget.total")}>
          {preparation ? (
            <RoundBudgetEditor preparation={preparation} />
          ) : round.budget === null ? (
            t("preparation.notSet")
          ) : (
            money(round.budget)
          )}
          {retainedDraft?.("budget")}
        </DescriptionListItem>
        <DescriptionListItem label={t("round.committeeDate")}>
          {preparation ? (
            <RoundDate preparation={preparation} />
          ) : round.meetingDate === null ? (
            t("preparation.notScheduled")
          ) : (
            <CalendarDate value={round.meetingDate} />
          )}
          {retainedDraft?.("meetingDate")}
        </DescriptionListItem>
        <DescriptionListItem label={t("preparation.responsibleManager")}>
          <ResponsibleManager round={round} preparation={preparation} />
          {retainedDraft?.("manager")}
        </DescriptionListItem>
      </DescriptionList>
    </div>
  );
};

const ResponsibleManager = ({
  round,
  preparation,
}: {
  round: PreparationRound;
  preparation?: PreparationEditing;
}) => {
  const { t } = useTranslation("roundPreparation");
  return (
    <span className={styles.manager}>
      {preparation ? (
        <RoundManager preparation={preparation} />
      ) : round.manager.trim() ? (
        <PersonIdentity name={round.manager.trim()} />
      ) : (
        <PersonIdentity
          name={t(
            round.managerNeedsReassignment ? "preparation.unassigned" : "preparation.unknownPerson",
          )}
          isPlaceholder
        />
      )}
      {round.manager.trim() && round.managerNeedsReassignment && (
        <StatusIndicator
          label={t("preparation.reassignmentStatus")}
          explanation={t("preparation.reassignmentNeeded")}
        />
      )}
    </span>
  );
};
