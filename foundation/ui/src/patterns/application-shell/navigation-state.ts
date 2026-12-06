import {
  createContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type FocusEvent,
  type RefObject,
} from "react";

import { compactQuery, matchesMedia } from "../../foundations/viewport";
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

const navigationCounterpart = (destination: HTMLElement | null, source: Element | null) => {
  if (!destination || !source) {
    return null;
  }
  if (source.closest(`.${sidebarStyles.contextTrigger}, .${sidebarStyles.contextPopover}`)) {
    return destination.querySelector(`.${sidebarStyles.contextTrigger}`);
  }
  if (source instanceof HTMLAnchorElement && source.hasAttribute("href")) {
    const links = Array.from(
      destination.querySelectorAll<HTMLAnchorElement>('a[href]:not([aria-disabled="true"])'),
    ).filter((link) => link.href === source.href);
    return links.length === 1
      ? (links[0] ?? null)
      : (links.find((link) => controlLabel(link) === controlLabel(source)) ?? null);
  }
  if (source instanceof HTMLButtonElement) {
    const label = controlLabel(source);
    const buttons = destination.querySelectorAll(
      'button:not(:disabled):not([aria-disabled="true"])',
    );
    return Array.from(buttons).find((button) => label && controlLabel(button) === label) ?? null;
  }
  return null;
};

const restoreAfterResize = (compact: boolean, getTarget: () => Element | null) => {
  // Wait for CSS-hidden controls to blur and for closing focus scopes to restore their triggers.
  requestAnimationFrame(() => {
    if (matchesMedia(compactQuery) === compact) {
      restoreLostFocus(getTarget());
    }
  });
};

const useBreakpointSurface = (
  compact: boolean,
  surface: RefObject<HTMLElement | null>,
  counterpart: RefObject<HTMLElement | null>,
  popupFocus?: RefObject<Element | null>,
) => {
  const restore = useCallback(
    (element: HTMLElement, active: Element | null) => {
      const inside = element.contains(active);
      if (
        matchesMedia(compactQuery) !== compact &&
        (inside || (active != null && popupFocus?.current === active))
      ) {
        restoreAfterResize(!compact, () =>
          navigationCounterpart(counterpart.current, inside ? active : null),
        );
      }
    },
    [compact, counterpart, popupFocus],
  );

  const onBlur = ({ currentTarget, target, relatedTarget }: FocusEvent<HTMLElement>) => {
    // A media rule can hide the surface before React receives the viewport change.
    if (!relatedTarget) {
      restore(currentTarget, target);
    }
  };

  const track = useCallback(
    (element: HTMLElement | null) => {
      surface.current = element;
      if (!element) {
        return;
      }
      return () => {
        restore(element, document.activeElement);
        surface.current = null;
        if (popupFocus) {
          popupFocus.current = null;
        }
      };
    },
    [popupFocus, restore, surface],
  );

  return { track, onBlur };
};

/** Read focus before removing a navigation surface and restore it after the swap. */
export const useBreakpointNavigationFocus = () => {
  const sidebar = useRef<HTMLElement | null>(null);
  const header = useRef<HTMLElement | null>(null);
  const sidebarFocus = useRef<Element | null>(null);
  const drawerFocus = useRef<Element | null>(null);
  const { track: trackSidebar, onBlur: onSidebarBlur } = useBreakpointSurface(
    false,
    sidebar,
    header,
    sidebarFocus,
  );
  const { track: trackHeader, onBlur: onHeaderBlur } = useBreakpointSurface(true, header, sidebar);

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
        restoreAfterResize(false, () => navigationCounterpart(sidebar.current, source));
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
