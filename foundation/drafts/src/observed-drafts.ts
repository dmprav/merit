import { draftLifetime, type DraftRecovery } from "./persistence";
import type { DraftValues } from "./types";
import type { DraftRecoveryState } from "./write-recovery";

export const reconcileObservedDrafts = <T>(
  current: DraftValues<T>,
  recovery: DraftRecoveryState,
  latest: DraftRecovery<T>,
): DraftValues<T> => {
  const drafts = { ...latest.drafts };
  const tokens = new Map(latest.tokens);
  for (const key of latest.cleanClosures ?? []) {
    // A peer closed its pristine editor. Keep this tab’s open copy available to edit.
    if (
      current[key] !== undefined &&
      draftLifetime(recovery.tokens.get(key)) === draftLifetime(tokens.get(key))
    ) {
      drafts[key] = current[key];
    }
  }
  for (const key of recovery.failures.keys()) {
    // Keep both writing and token together when the person hasn't seen the stored value.
    drafts[key] = current[key];
    const seen = recovery.tokens.get(key);
    if (seen === undefined) {
      tokens.delete(key);
    } else {
      tokens.set(key, seen);
    }
  }
  for (const key of latest.incompatible) {
    recovery.failures.set(key, "unavailable");
    drafts[key] = current[key];
  }
  recovery.incompatible = latest.incompatible;
  recovery.tokens = tokens;
  return drafts;
};
