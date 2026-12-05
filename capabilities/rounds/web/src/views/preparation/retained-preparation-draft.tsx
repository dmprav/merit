import { useTranslation } from "react-i18next";

import { RetainedDraftNotice } from "@merit/forms";
import { Reading } from "@merit/ui/layout";

import { isPreparationEnded } from "../../controllers/preparation/drafts";
import type { PreparationDraft } from "../../controllers/preparation/preparation-state";
import type { PreparationEditing } from "./use-preparation-editing";

const draftText = (draft: PreparationDraft, managers: PreparationEditing["managers"]) => {
  switch (draft.section) {
    case "title":
      return draft.value.title;
    case "purpose":
      return draft.value.purpose;
    case "criteria":
      return draft.value.criteria
        .map(({ title, description }) => [title, description].filter(Boolean).join("\n"))
        .join("\n\n");
    case "budget":
      return [draft.value.amount, draft.value.reason].filter(Boolean).join("\n\n");
    case "meetingDate":
      return draft.value.meetingDate;
    case "manager": {
      const manager = managers.find(({ userId }) => userId === draft.value.userId);
      return manager?.name ?? manager?.email ?? "";
    }
  }
};

export const RetainedPreparationDraft = ({
  draft,
  preparation,
  onDiscard,
}: {
  draft: PreparationDraft;
  preparation: PreparationEditing;
  onDiscard: () => void;
}) => {
  const { t } = useTranslation("roundPreparation");
  const text = draftText(draft, preparation.managers);
  return (
    <RetainedDraftNotice
      title={t("preparation.retainedTitle")}
      message={t("preparation.roundEnded")}
      textToCopy={text}
      autoFocus={
        preparation.editing === draft.section ||
        (draft.section === "title" && isPreparationEnded(preparation.error))
      }
      isDisabled={preparation.pending}
      onDiscard={onDiscard}
    >
      {text ? (
        <Reading as="p" prose={false}>
          {text}
        </Reading>
      ) : null}
    </RetainedDraftNotice>
  );
};
