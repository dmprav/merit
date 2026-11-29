import type { DecisionInput, DecisionVersion } from "@merit/decisions/domain";
import { useDraftEditor } from "@merit/drafts";

import type {
  DecisionApplication,
  DecisionDraft,
  DecisionFailure,
  SaveDecision,
} from "../../contracts/decisions";
import { decisionDraft } from "./form-state";

export const useDecisionEditor = ({
  application,
  current,
  ready = true,
  draft,
  onDraftChange,
  onSave,
  onClose,
}: {
  application: DecisionApplication;
  current: DecisionVersion | undefined;
  ready?: boolean;
  draft?: DecisionDraft;
  onDraftChange: (draft: DecisionDraft | undefined, cleanClose?: boolean) => void;
  onSave: SaveDecision;
  onClose: () => void | Promise<void>;
}) =>
  useDraftEditor<DecisionDraft, DecisionInput, DecisionFailure>({
    initialDraft: decisionDraft(current?.decision ?? null, application.managerRecommendation),
    ready,
    draft,
    onDraftChange,
    onSave,
    onClose,
  });
