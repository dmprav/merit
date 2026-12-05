import { useEffect, useRef, useState } from "react";

import type { IntakeSection } from "../../controllers/intake/intake-state";

/** Restore focus after the editor closes and React commits the available targets. */
export const useIntakeFocusRestore = (editingSection: IntakeSection | null | undefined) => {
  const intakeTitle = useRef<HTMLSpanElement>(null);
  const submissionHeading = useRef<HTMLHeadingElement>(null);
  const intakeTriggers = useRef<Partial<Record<IntakeSection, HTMLButtonElement | null>>>({});
  const restoreSection = useRef<IntakeSection | null>(null);
  const lastSection = useRef<IntakeSection | null>(null);
  const [, setRestoreRequests] = useState(0);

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
      const section = restoreSection.current;
      restoreSection.current = null;
      if (!section || document.activeElement !== document.body) {
        return;
      }
      const fallback = section === "content" ? submissionHeading.current : intakeTitle.current;
      (intakeTriggers.current[section] ?? fallback)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  const requestFocusRestore = () => {
    // Saving can close the editor before the refresh finishes, so ensure another render.
    restoreSection.current = editingSection ?? lastSection.current;
    setRestoreRequests((count) => count + 1);
  };

  const setTrigger = (section: IntakeSection, element: HTMLButtonElement | null) => {
    intakeTriggers.current[section] = element;
  };

  return { intakeTitle, submissionHeading, setTrigger, requestFocusRestore };
};
