import { previewCommitment, readyForFunding, type CommitmentPreview } from "./commitment";
import {
  prepareDecision,
  type Decision,
  type DecisionContent,
  type DecisionInput,
  type DecisionIssue,
} from "./decision";
import { commitsFunding } from "./decision-outcome";

type CommitmentRejection = Extract<CommitmentPreview, { ok: false }>;

export type DecisionChange<Current extends DecisionContent> =
  | { status: "invalid"; issues: readonly DecisionIssue[] }
  | { status: "unchanged"; current: Current }
  | { status: "application_not_ready" }
  | { status: "commitment_rejected"; rejection: CommitmentRejection }
  | {
      status: "ok";
      decision: Decision;
      totals: Extract<CommitmentPreview, { ok: true }>["totals"];
    };

/**
 * Checks a change to a case's decision against everything that governs it: the decision rules
 * and the explanation a change needs, an application ready for funding, and a round that still
 * covers the commitment. The saved command and the seeded amendment both decide through it, so
 * a rule added here binds both. A change that passes returns the complete version, recorded by
 * `recorder` against `applicationVersion`.
 */
export const checkDecisionChange = <Current extends DecisionContent>(change: {
  current: Current | null;
  input: DecisionInput;
  recordedAt: string;
  recorder: Decision["recorder"];
  applicationVersion: Decision["applicationVersion"];
  application: Parameters<typeof readyForFunding>[0];
  round: Parameters<typeof previewCommitment>[0];
}): DecisionChange<Current> => {
  const prepared = prepareDecision(change.current, change.input, change.recordedAt);
  if (!prepared.ok) {
    return { status: "invalid", issues: prepared.issues };
  }
  if (prepared.unchanged) {
    return { status: "unchanged", current: prepared.current };
  }
  const { decision: content } = prepared;
  if (commitsFunding(content.outcome) && !readyForFunding(change.application)) {
    return { status: "application_not_ready" };
  }
  const preview = previewCommitment(change.round, change.current, content);
  const decision: Decision = {
    ...content,
    recorder: change.recorder,
    recordedAt: change.recordedAt,
    applicationVersion: change.applicationVersion,
  };
  return preview.ok
    ? { status: "ok", decision, totals: preview.totals }
    : { status: "commitment_rejected", rejection: preview };
};
