import { useLayoutEffect, useState } from "react";

import {
  canDeleteApplication,
  isWithdrawn,
  type IntakeApplication,
} from "@merit/applications/domain";

import type { CurrentIntake, IntakeActivity } from "../../contracts/intake";
import type { IntakeConfirmation } from "./intake-state";

type PendingConfirmation = {
  action: IntakeConfirmation;
  revision: number;
  target: string | number;
  recovery?: "required" | { revision: number | null };
};

/** An action can only be reconfirmed against the same eligible target. */
const confirmationTarget = (
  action: IntakeConfirmation,
  application: IntakeApplication,
  state: CurrentIntake["state"],
  activity: IntakeActivity,
) => {
  switch (action) {
    case "discard_revision":
      return !isWithdrawn(application) && state.workingRevision
        ? (state.workingRevisionStart ?? state.revision)
        : null;
    case "delete":
      return canDeleteApplication(application, {
        ...activity,
        hasDecision: state.decisions?.hasDecision ?? false,
        hasCommitment: state.decisions?.hasCommitment ?? false,
      })
        ? application.id
        : null;
    case "withdraw":
      return isWithdrawn(application) ? null : application.id;
    case "reinstate":
      return application.withdrawal?.recorder.recordedAt ?? null;
  }
};

export const useIntakeConfirmation = (
  application: IntakeApplication,
  state: CurrentIntake["state"],
  activity: IntakeActivity,
) => {
  const [opened, setOpened] = useState<PendingConfirmation | null>(null);
  const [openings, setOpenings] = useState(0);
  const confirmation =
    opened && confirmationTarget(opened.action, application, state, activity) === opened.target
      ? opened
      : null;
  const recovery = confirmation?.recovery;
  // Some reads publish the new intake through the parent without returning a snapshot.
  const refreshedRevision =
    recovery && recovery !== "required" ? (recovery.revision ?? state.revision) : undefined;
  useLayoutEffect(() => {
    if (opened && !confirmation) {
      setOpened(null);
    }
    if (
      confirmation &&
      refreshedRevision !== undefined &&
      refreshedRevision > confirmation.revision &&
      refreshedRevision === state.revision
    ) {
      setOpened({ ...confirmation, revision: refreshedRevision, recovery: undefined });
    }
  }, [opened, confirmation, refreshedRevision, state.revision]);

  const setConfirmation = (action: IntakeConfirmation | null) => {
    const target = action && confirmationTarget(action, application, state, activity);
    if (action && target !== null) {
      setOpenings((count) => count + 1);
      setOpened({ action, revision: state.revision, target });
    } else {
      setOpened(null);
    }
  };

  const requireRefresh = () => {
    setOpened((value) =>
      value && value === confirmation ? { ...value, recovery: "required" } : value,
    );
  };

  const syncRefreshedRevision = (current: CurrentIntake | void) => {
    setOpened((value) =>
      value && value === confirmation
        ? { ...value, recovery: { revision: current?.state.revision ?? null } }
        : value,
    );
  };

  return {
    confirmation,
    setConfirmation,
    openings,
    needsRefresh: recovery !== undefined,
    requireRefresh,
    syncRefreshedRevision,
  };
};
