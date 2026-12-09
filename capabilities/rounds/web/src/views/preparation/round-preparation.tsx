import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { FormDialog } from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { decodeMoney } from "@merit/money";
import { RemotePagedContent } from "@merit/query/pages";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { Attribution } from "@merit/ui/attribution";
import { Button } from "@merit/ui/button";
import { ChoiceList } from "@merit/ui/choice-list";
import { DateChoice } from "@merit/ui/date-choice";
import { DialogContent, PickerPopover } from "@merit/ui/dialog";
import { Disclosure } from "@merit/ui/disclosure";
import { EditorLoading, EditorClose } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { InlineName } from "@merit/ui/inline-name";
import { Inline, Reading } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { PagedContent } from "@merit/ui/paged-content";
import { PersonIdentity } from "@merit/ui/person-identity";
import { PropertyButton } from "@merit/ui/property-button";
import { Section } from "@merit/ui/sections";
import { Timeline, TimelineEntry } from "@merit/ui/timeline";
import { Tooltip } from "@merit/ui/tooltip";

import {
  hasPreparationDraft,
  hasPreparationSectionConflict,
  type PreparationSection,
} from "../../controllers/preparation/preparation-state";
import { preparationError } from "./messages";
import { PreparationForm } from "./preparation-form";
import { type RoundPreparationProps } from "./round-preparation-actions";
import type { PreparationEditing } from "./use-preparation-editing";

export { RoundActions, RoundDeleteConfirmation, RoundFeedback } from "./round-preparation-actions";

export const RoundEditButton = ({
  preparation,
  section,
  value,
  valueText,
}: {
  preparation: Pick<PreparationEditing, "draftFor" | "pending" | "open" | "registerEditTrigger">;
  section: Exclude<PreparationSection, "title">;
  value?: ReactNode;
  valueText?: string;
}) => {
  const { t } = useTranslation("roundPreparation");
  const draft = preparation.draftFor(section);
  const changed = draft && hasPreparationDraft(draft);
  const label = changed ? t(`preparation.resume.${section}`) : t(`preparation.edit.${section}`);
  if (value != null) {
    return (
      <PropertyButton
        ref={(element) => preparation.registerEditTrigger(section, element)}
        action={section === "manager" || section === "meetingDate" ? "choose" : "edit"}
        label={valueText ? t("preparation.editValue", { action: label, value: valueText }) : label}
        draftLabel={changed ? t("preparation.unsaved") : undefined}
        isDisabled={preparation.pending}
        onPress={() => preparation.open(section)}
      >
        {value}
      </PropertyButton>
    );
  }

  return (
    <Tooltip content={label}>
      <Button
        ref={(element) => preparation.registerEditTrigger(section, element)}
        variant="quiet"
        iconOnly
        data-draft={changed || undefined}
        aria-label={label}
        isDisabled={preparation.pending}
        onPress={() => preparation.open(section)}
      >
        <Icon name="edit" />
      </Button>
    </Tooltip>
  );
};

export const RoundEditor = ({
  preparation,
  section,
}: RoundPreparationProps & { section: "purpose" | "criteria" | "budget" }) => {
  const { t } = useTranslation(["roundPreparation", "common"]);
  const { money } = useFormat();
  const { round } = preparation;
  const draft = preparation.draftFor(section);
  const { criteriaImpact } = round;

  if (!preparation.ready || !draft) {
    const loading = <EditorLoading />;
    return section === "budget" ? (
      <DialogContent label={t("preparation.edit.budget")}>{loading}</DialogContent>
    ) : (
      <div role="group" aria-label={t(`preparation.edit.${section}`)}>
        {loading}
        <EditorClose label={t("preparation.close")} onClose={() => preparation.close()} />
      </div>
    );
  }

  const isConflict =
    draft.mixedBasis ||
    (draft.revision !== preparation.revision && hasPreparationSectionConflict(draft, round));

  return (
    <>
      {section === "criteria" &&
        (criteriaImpact.assessments > 0 || criteriaImpact.requests > 0) && (
          <Notice appearance="inline" tone="warning">
            {t("preparation.criteriaImpact", criteriaImpact)}
          </Notice>
        )}
      {draft && (
        <PreparationForm
          draft={draft}
          round={round}
          budgetPreviouslySet={preparation.budgetHistory.length > 0}
          afterFields={
            section === "budget" &&
            preparation.budgetHistory.length > 0 && <BudgetHistory preparation={preparation} />
          }
          conflictRevision={isConflict ? preparation.revision : undefined}
          needsRefresh={preparation.needsRefresh}
          onRefresh={() => preparation.refresh("read")}
          isPending={preparation.pending}
          saveError={preparationError(t, preparation.error, money)}
          onChange={(value) => preparation.updateDraft(value)}
          onCancel={preparation.close}
          onDiscard={() => preparation.discard(section)}
          inline={section === "purpose" || section === "criteria"}
          onSave={async (draft) =>
            preparationError(
              t,
              await preparation.saveDraft(draft, isConflict ? preparation.revision : undefined),
              money,
            )
          }
        />
      )}
    </>
  );
};

export const BudgetHistory = ({
  preparation,
  headingLevel = 3,
}: {
  preparation: Pick<PreparationEditing, "budgetHistory" | "historySource">;
  headingLevel?: 2 | 3;
}) => {
  const { t } = useTranslation("roundPreparation");
  const { money } = useFormat();
  const [expanded, setExpanded] = useState(false);

  return (
    <Disclosure
      title={t("preparation.budgetHistory")}
      headingLevel={headingLevel}
      onExpandedChange={setExpanded}
    >
      <RemotePagedContent
        source={preparation.historySource}
        entries={preparation.budgetHistory}
        active={expanded}
      >
        {(page) => (
          <PagedContent {...page}>
            {(entries) => (
              <Timeline>
                {entries.map((entry) => (
                  <TimelineEntry
                    key={entry.revision}
                    headingLevel={headingLevel === 2 ? 3 : 4}
                    title={t("preparation.budgetTransition", {
                      before:
                        entry.before === null
                          ? t("preparation.notSet")
                          : money(decodeMoney(entry.before)),
                      after:
                        entry.after === null
                          ? t("preparation.notSet")
                          : money(decodeMoney(entry.after)),
                    })}
                    attribution={
                      <Inline align="baseline" gap={3}>
                        <Attribution actor={entry.actor} recordedAt={entry.recordedAt} />
                        <ActionProvenance value={entry.provenance} detail />
                      </Inline>
                    }
                  >
                    {entry.reason && (
                      <Reading as="p" prose={false}>
                        {entry.reason}
                      </Reading>
                    )}
                  </TimelineEntry>
                ))}
              </Timeline>
            )}
          </PagedContent>
        )}
      </RemotePagedContent>
    </Disclosure>
  );
};

export const RoundTitle = ({
  preparation,
}: {
  preparation: Pick<PreparationEditing, "round" | "pending" | "renameRound" | "ready">;
}) => {
  const { t } = useTranslation(["roundPreparation", "common"]);
  const { money } = useFormat();

  return (
    <InlineName
      value={preparation.round.title}
      label={t("preparation.edit.title")}
      errorMessage={t("preparation.saveError")}
      isPreparing={!preparation.ready}
      isDisabled={preparation.pending}
      onSave={async (title) => preparationError(t, await preparation.renameRound(title), money)}
    />
  );
};

export const RoundBudget = ({ preparation }: RoundPreparationProps) => {
  const { t } = useTranslation("roundPreparation");
  const { money } = useFormat();
  const value =
    preparation.round.budget === null ? t("preparation.notSet") : money(preparation.round.budget);

  return (
    <FormDialog
      title={t("preparation.edit.budget")}
      trigger={
        <RoundEditButton
          preparation={preparation}
          section="budget"
          value={value}
          valueText={value}
        />
      }
      isOpen={preparation.editing === "budget"}
      isDismissDisabled={preparation.pending}
      onOpenChange={(open) =>
        open ? preparation.open("budget") : preparation.close({ restoreFocus: false })
      }
    >
      <RoundEditor preparation={preparation} section="budget" />
    </FormDialog>
  );
};

export const RoundDate = ({
  preparation,
}: {
  preparation: QuickEditorState & Pick<PreparationEditing, "round" | "changeMeetingDate">;
}) => {
  const { t } = useTranslation(["roundPreparation", "common"]);
  const { calendarDate } = useFormat();
  const { round, pending } = preparation;
  const value = round.meetingDate ? calendarDate(round.meetingDate) : t("preparation.notScheduled");

  return (
    <QuickEditor preparation={preparation} section="meetingDate" value={value} valueText={value}>
      <DateChoice
        applyLabel={t("preparation.saveDate")}
        cancelLabel={t("common:cancel")}
        onCancel={preparation.close}
        value={round.meetingDate}
        label={t("round.committeeDate")}
        clearLabel={t("preparation.clearDate")}
        invalidMessage={t("preparation.dateInvalid")}
        isDisabled={pending}
        onChoose={(meetingDate) => void preparation.changeMeetingDate(meetingDate)}
      />
    </QuickEditor>
  );
};

export const RoundManager = ({
  preparation,
}: {
  preparation: QuickEditorState & Pick<PreparationEditing, "round" | "managers" | "assignManager">;
}) => {
  const { t } = useTranslation("roundPreparation");
  const { round, pending, managers } = preparation;
  const name = round.manager.trim();
  const valueText =
    name ||
    t(round.managerNeedsReassignment ? "preparation.unassigned" : "preparation.unknownPerson");

  return (
    <QuickEditor
      preparation={preparation}
      section="manager"
      value={<PersonIdentity name={valueText} isPlaceholder={!name} />}
      valueText={valueText}
    >
      <ChoiceList
        label={t("preparation.chooseManager")}
        searchLabel={t("preparation.searchPeople")}
        emptyLabel={t("preparation.noPeople")}
        selectedKey={round.managerUserId ?? null}
        isDisabled={pending}
        items={managers.map((manager) => ({
          id: manager.userId,
          label: manager.name ?? manager.email ?? t("preparation.unknownPerson"),
          description: manager.name ? (manager.email ?? undefined) : undefined,
        }))}
        onChoose={(userId) => void preparation.assignManager(userId)}
      />
    </QuickEditor>
  );
};

type QuickEditorState = Pick<
  PreparationEditing,
  "draftFor" | "pending" | "open" | "close" | "editing" | "error" | "registerEditTrigger" | "ready"
>;

const QuickEditor = ({
  preparation,
  section,
  value,
  valueText,
  children,
}: {
  preparation: QuickEditorState;
  section: "meetingDate" | "manager";
  value: ReactNode;
  valueText: string;
  children: ReactNode;
}) => {
  const { t } = useTranslation("roundPreparation");
  const { money } = useFormat();

  return (
    <PickerPopover
      title={t(`preparation.edit.${section}`)}
      placement="left top"
      trigger={
        <RoundEditButton
          preparation={preparation}
          section={section}
          value={value}
          valueText={valueText}
        />
      }
      isOpen={preparation.editing === section}
      isDismissDisabled={preparation.pending}
      onOpenChange={(open) =>
        open ? preparation.open(section) : preparation.close({ restoreFocus: false })
      }
    >
      {!preparation.ready ? (
        <DialogContent label={t(`preparation.edit.${section}`)}>
          <Section title={t(`preparation.edit.${section}`)}>
            <EditorLoading />
          </Section>
        </DialogContent>
      ) : (
        children
      )}
      {preparation.error && (
        <Notice tone="danger" role="alert">
          {preparationError(t, preparation.error, money)}
        </Notice>
      )}
    </PickerPopover>
  );
};
