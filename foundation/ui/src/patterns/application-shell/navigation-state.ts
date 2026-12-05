import {
  createContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type FocusEvent,
} from "react";

import { compactQuery, matchesMedia } from "../../foundations/viewport";

export const LocationKeyContext = createContext<string | undefined>(undefined);

const focusMain = () => document.getElementById("main")?.focus({ preventScroll: true });

/** Navigation owns focus once a closing popup's focus scope has restored its trigger. */
export const focusMainAfterRestore = () => requestAnimationFrame(focusMain);

const hasLostFocus = () => {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
};

/** Keep focus if it survived the swap. Otherwise try the preferred target, then main. */
export const restoreLostFocus = (target: Element | null) => {
  if (!hasLostFocus()) {
    return;
  }
  if (target instanceof HTMLElement && target !== document.body && target.isConnected) {
    target.focus({ preventScroll: true });
  }
  if (hasLostFocus()) {
    focusMain();
  }
};

const navigationLink = (active: Element | null) =>
  active instanceof HTMLAnchorElement && active.hasAttribute("href") ? active : null;

const linkLabel = (link: HTMLAnchorElement) =>
  link.getAttribute("aria-label") ?? link.textContent?.trim();

const sidebarCounterpart = (sidebar: HTMLElement | null, source: HTMLAnchorElement | null) => {
  if (!sidebar || !source) {
    return null;
  }
  const matches = Array.from(
    sidebar.querySelectorAll<HTMLAnchorElement>('a[href]:not([aria-disabled="true"])'),
  ).filter((link) => link.href === source.href);
  if (matches.length <= 1) {
    return matches[0] ?? null;
  }
  return matches.find((link) => linkLabel(link) === linkLabel(source)) ?? null;
};

const focusMainIfLost = () => requestAnimationFrame(() => restoreLostFocus(null));

const onSidebarBlur = ({ target, relatedTarget }: FocusEvent<HTMLElement>) => {
  // The compact media rule can hide the sidebar before React receives the viewport change.
  if (!relatedTarget && matchesMedia(compactQuery) && navigationLink(target)) {
    focusMainIfLost();
  }
};

/** Read focus before removing either navigation surface and restore it after the swap. */
export const useBreakpointNavigationFocus = () => {
  const sidebar = useRef<HTMLElement | null>(null);
  const drawerFocus = useRef<Element | null>(null);

  const onDrawerFocusCapture = ({ target }: FocusEvent<HTMLDivElement>) => {
    // React focus events reach the drawer from its portalled popups.
    drawerFocus.current = target;
  };

  const trackSidebar = useCallback((element: HTMLElement | null) => {
    sidebar.current = element;
    if (!element) {
      return;
    }
    return () => {
      sidebar.current = null;
      if (matchesMedia(compactQuery) && element.contains(navigationLink(document.activeElement))) {
        focusMainIfLost();
      }
    };
  }, []);

  const trackDrawer = useCallback((content: HTMLDivElement | null) => {
    const dialog = content?.closest('[role="dialog"]');
    if (!dialog) {
      return;
    }
    return () => {
      const active = document.activeElement;
      const inDialog = dialog.contains(active);
      const inDrawerContent = active != null && drawerFocus.current === active;
      drawerFocus.current = null;
      if (!matchesMedia(compactQuery) && (inDialog || inDrawerContent)) {
        const link = inDialog ? navigationLink(active) : null;
        // Wait for the drawer's focus scope to finish restoring its own target.
        requestAnimationFrame(() => restoreLostFocus(sidebarCounterpart(sidebar.current, link)));
      }
    };
  }, []);

  return { trackSidebar, trackDrawer, onSidebarBlur, onDrawerFocusCapture };
};

/** Closes an open popup when the location changes, such as on browser Back or Forward. */
export const useCloseOnLocationChange = (
  locationKey: string | undefined,
  open: boolean,
  setOpen: (open: boolean) => void,
) => {
  const closeIfOpen = useEffectEvent(() => {
    if (open) {
      setOpen(false);
      focusMainAfterRestore();
    }
  });
  useEffect(() => closeIfOpen(), [locationKey]);
};
