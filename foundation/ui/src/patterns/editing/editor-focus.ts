import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * Returns focus to a section's edit action after its editor closes. Attach `editButton` to
 * the action and call `markRestoreFocus` from the close handler; focus moves on the next
 * render, once the action is back in the page. A close can nominate a heading when the
 * action is going away. Focus returns only when it was inside the
 * editor, which leaves it on the page body once the editor unmounts; a person who moved focus
 * elsewhere while a save was pending keeps it there.
 */
export const useEditorFocusRestore = () => {
  const editButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingRef = useCallback((element: HTMLHeadingElement | null) => {
    heading.current = element;
  }, []);
  const restoreFocus = useRef<RefObject<HTMLElement | null> | null>(null);
  useEffect(() => {
    const target = restoreFocus.current?.current;
    if (target) {
      const active = document.activeElement;
      if (!active || active === document.body) {
        target.focus();
      }
      restoreFocus.current = null;
    }
  });

  const markRestoreFocus = (returnToHeading = false) => {
    restoreFocus.current = restoreFocus.current ?? (returnToHeading ? heading : editButton);
  };

  const withDiscardFocus =
    (close: (discard: boolean) => Promise<void>, actionUnavailable: boolean) =>
    (discard = false) => {
      if (discard && actionUnavailable) {
        markRestoreFocus(true);
      }
      return close(discard);
    };

  return { editButton, headingRef, markRestoreFocus, withDiscardFocus };
};
