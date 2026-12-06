import {
  createContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type FocusEvent,
} from "react";

import { compactQuery, matchesMedia } from "../../foundations/viewport";
import shellStyles from "./application-shell.module.css";
import sidebarStyles from "./application-sidebar.module.css";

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

const controlLabel = (control: Element) =>
  control.getAttribute("aria-label") ?? control.textContent?.trim();

const onlyMatch = <T>(candidates: Iterable<T>, matches: (candidate: T) => boolean) => {
  const matching = Array.from(candidates).filter(matches);
  return matching.length === 1 ? (matching[0] ?? null) : null;
};

const rowDestination = (control: Element) =>
  control.closest("li")?.querySelector<HTMLAnchorElement>(":scope > a[href]")?.href;

const navigationCounterpart = (destination: HTMLElement | null, source: Element | null) => {
  if (!destination || !source) {
    return null;
  }
  if (source.closest(`.${sidebarStyles.contextTrigger}, .${sidebarStyles.contextPopover}`)) {
    return destination.querySelector<HTMLButtonElement>(`.${sidebarStyles.contextTrigger}`);
  }
  if (source instanceof HTMLAnchorElement && source.hasAttribute("href")) {
    const links = Array.from(
      destination.querySelectorAll<HTMLAnchorElement>('a[href]:not([aria-disabled="true"])'),
    ).filter((link) => link.href === source.href);
    return links.length === 1
      ? (links[0] ?? null)
      : onlyMatch(links, (link) => controlLabel(link) === controlLabel(source));
  }
  if (source instanceof HTMLButtonElement) {
    const label = controlLabel(source);
    const href = rowDestination(source);
    const buttons = destination.querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled):not([aria-disabled="true"])',
    );
    return label
      ? onlyMatch(
          buttons,
          (button) => rowDestination(button) === href && controlLabel(button) === label,
        )
      : null;
  }
  return null;
};

const restoreAfterResize = (compact: boolean, restore: () => void) => {
  // Wait for CSS-hidden controls to blur and for closing focus scopes to restore their triggers.
  requestAnimationFrame(() => {
    if (matchesMedia(compactQuery) === compact) {
      restore();
    }
  });
};

const portalTrigger = (surface: Element, source: Element) => {
  const dialog = source.closest('[role="dialog"]');
  // The drawer restores its own focus, including when a workspace option was focused.
  if (!dialog?.id || dialog.matches(`.${shellStyles.drawerDialog}`)) {
    return null;
  }
  return onlyMatch(
    surface.querySelectorAll("button[aria-controls]"),
    (button) => button.getAttribute("aria-controls") === dialog.id,
  );
};

const restoreInPortal = (destination: HTMLElement | null, trigger: Element, source: Element) => {
  const counterpart = navigationCounterpart(destination, trigger);
  const controlledId = counterpart?.getAttribute("aria-controls");
  const dialog = controlledId ? document.getElementById(controlledId) : null;
  const target = navigationCounterpart(dialog, source);
  // A remounted dialog may take focus itself before the shell can restore its focused control.
  if (target && document.activeElement === dialog) {
    target.focus({ preventScroll: true });
    return;
  }
  restoreLostFocus(target ?? dialog ?? counterpart);
};

const restoreSurface = (
  compact: boolean,
  surface: HTMLElement,
  source: Element | null,
  getCounterpart: () => HTMLElement | null,
  inSidebarPopup = false,
) => {
  if (!source || matchesMedia(compactQuery) === compact) {
    return;
  }
  if (surface.contains(source)) {
    restoreAfterResize(!compact, () =>
      restoreLostFocus(navigationCounterpart(getCounterpart(), source)),
    );
    return;
  }
  const trigger = portalTrigger(surface, source);
  if (trigger) {
    restoreAfterResize(!compact, () => restoreInPortal(getCounterpart(), trigger, source));
  } else if (inSidebarPopup) {
    restoreAfterResize(!compact, () => restoreLostFocus(null));
  }
};

/** Read focus before removing a navigation surface and restore it after the swap. */
export const useBreakpointNavigationFocus = () => {
  const sidebar = useRef<HTMLElement | null>(null);
  const header = useRef<HTMLElement | null>(null);
  const sidebarFocus = useRef<Element | null>(null);
  const drawerFocus = useRef<Element | null>(null);

  const trackSidebar = useCallback((element: HTMLElement | null) => {
    if (!element) {
      return;
    }
    sidebar.current = element;
    return () => {
      const active = document.activeElement;
      restoreSurface(false, element, active, () => header.current, sidebarFocus.current === active);
      sidebar.current = null;
      sidebarFocus.current = null;
    };
  }, []);

  const trackHeader = useCallback((element: HTMLElement | null) => {
    if (!element) {
      return;
    }
    header.current = element;
    return () => {
      restoreSurface(true, element, document.activeElement, () => sidebar.current);
      header.current = null;
    };
  }, []);

  // A media rule can hide the surface before React receives the viewport change.
  const onSidebarBlur = ({ currentTarget, target, relatedTarget }: FocusEvent<HTMLElement>) => {
    if (!relatedTarget) {
      restoreSurface(
        false,
        currentTarget,
        target,
        () => header.current,
        sidebarFocus.current === target,
      );
    }
  };

  const onHeaderBlur = ({ currentTarget, target, relatedTarget }: FocusEvent<HTMLElement>) => {
    if (!relatedTarget) {
      restoreSurface(true, currentTarget, target, () => sidebar.current);
    }
  };

  const onSidebarFocusCapture = ({ target }: FocusEvent<HTMLElement>) => {
    // React focus events reach the sidebar from portalled popups such as the workspace switcher.
    sidebarFocus.current = target;
  };

  const onDrawerFocusCapture = ({ target }: FocusEvent<HTMLDivElement>) => {
    drawerFocus.current = target;
  };

  const trackDrawer = useCallback((content: HTMLDivElement | null) => {
    const dialog = content?.closest('[role="dialog"]');
    if (!content || !dialog) {
      return;
    }
    return () => {
      const active = document.activeElement;
      const inDrawerContent = active != null && drawerFocus.current === active;
      drawerFocus.current = null;
      if (!matchesMedia(compactQuery) && (dialog.contains(active) || inDrawerContent)) {
        const source =
          content.contains(active) || active?.closest(`.${sidebarStyles.contextPopover}`)
            ? active
            : null;
        restoreAfterResize(false, () =>
          restoreLostFocus(navigationCounterpart(sidebar.current, source)),
        );
      }
    };
  }, []);

  return {
    trackSidebar,
    trackHeader,
    trackDrawer,
    onSidebarBlur,
    onHeaderBlur,
    onSidebarFocusCapture,
    onDrawerFocusCapture,
  };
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
