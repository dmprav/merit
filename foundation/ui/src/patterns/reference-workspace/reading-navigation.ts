import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { matchesMedia } from "../../foundations/viewport";

/** Matches the stylesheet breakpoint where the panes stack and the document scrolls. */
export const stackedPanesQuery = "(max-width: 900px), (max-height: 599px)";

export const ReadingViewportContext = createContext<RefObject<HTMLElement | null> | null>(null);

/**
 * Tracks the chosen reference and restores each one's scroll position when people return to it.
 * `moveReference` focuses the viewport unless called with `focusViewport: false`, such as while an
 * editor beside it keeps focus. Call it as useReferenceViewport(initial).
 */
export const useReferenceViewport = <Key extends string>(initial: Key) => {
  const [reference, setReference] = useState<Key>(initial);
  const referenceViewport = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Partial<Record<Key, number>>>({});
  const referenceFrame = useRef<number | null>(null);

  const moveReference = (next: Key, { focusViewport = true } = {}) => {
    scrollPositions.current[reference] = referenceViewport.current?.scrollTop ?? 0;
    setReference(next);
    if (referenceFrame.current !== null) {
      cancelAnimationFrame(referenceFrame.current);
    }
    referenceFrame.current = requestAnimationFrame(() => {
      referenceFrame.current = null;
      if (referenceViewport.current) {
        referenceViewport.current.scrollTop = scrollPositions.current[next] ?? 0;
      }
      if (focusViewport) {
        referenceViewport.current?.focus({ preventScroll: true });
      }
      if (matchesMedia(stackedPanesQuery)) {
        referenceViewport.current?.scrollIntoView({ block: "start" });
      }
    });
  };

  useEffect(
    () => () => {
      if (referenceFrame.current !== null) {
        cancelAnimationFrame(referenceFrame.current);
      }
    },
    [],
  );

  return {
    reference,
    referenceViewport,
    moveReference,
    resetScroll: (target: Key) => {
      scrollPositions.current[target] = 0;
    },
  };
};

/**
 * Captures reading position before an in-pane list is replaced. Call the returned
 * restore function in a layout effect after the list mounts again, and restore
 * its trigger's focus with preventScroll. The physical scroll owner wins for
 * nested dialogs; stacked panes and standalone content use document scrolling.
 */
const useReadingPosition = (anchor: RefObject<HTMLElement | null>) => {
  const viewport = use(ReadingViewportContext);
  return () => {
    const owner = readingScrollOwner(
      anchor.current,
      anchor.current?.closest<HTMLElement>("[data-reading-viewport]") ?? viewport?.current ?? null,
    );
    const top = owner ? owner.scrollTop : window.scrollY;
    const left = owner ? owner.scrollLeft : window.scrollX;
    return () => {
      if (owner) {
        if (owner.isConnected) {
          owner.scrollTop = top;
          owner.scrollLeft = left;
        }
      } else {
        window.scrollTo({ top, left, behavior: "instant" });
      }
    };
  };
};

/**
 * Visits details within a pane and returns through their reading positions. Attach root and heading
 * to each destination. Resolve the originating control after it remounts; Back restores its focus
 * without moving the saved position. Destinations and their labels remain feature-owned. It returns
 * `root`, `heading`, `open`, `back`, `reset` and `previous`.
 */
export const useReadingNavigation = <Destination>(initial: Destination | null = null) => {
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const capturePosition = useReadingPosition(root);

  type Visit = {
    destination: Destination | null;
    target: () => HTMLElement | null;
    restore: () => void;
  };

  const trail = useRef<Visit[]>([]);
  const returning = useRef<Visit | null>(null);
  const [navigation, setNavigation] = useState<{
    destination: Destination | null;
    previous: Destination | null;
  }>({ destination: initial, previous: null });

  useLayoutEffect(() => {
    if (returning.current) {
      returning.current.target()?.focus({ preventScroll: true });
      returning.current.restore();
      returning.current = null;
    } else if (navigation.destination !== null) {
      heading.current?.focus();
    }
  }, [navigation]);

  return {
    ...navigation,
    root,
    heading,
    /** Replace the trail when entering from outside the reading pane or returning to its list. */
    reset: (destination: Destination | null = null, target: Visit["target"] = () => null) => {
      trail.current =
        destination === null ? [] : [{ destination: null, target, restore: capturePosition() }];
      returning.current = null;
      setNavigation({ destination, previous: null });
    },
    open: (destination: Destination, target: Visit["target"]) => {
      trail.current.push({
        destination: navigation.destination,
        target,
        restore: capturePosition(),
      });
      setNavigation({ destination, previous: navigation.destination });
    },
    back: () => {
      returning.current = trail.current.pop() ?? null;
      setNavigation({
        destination: returning.current?.destination ?? null,
        previous: trail.current.at(-1)?.destination ?? null,
      });
    },
  };
};

const readingScrollOwner = (anchor: HTMLElement | null, viewport: HTMLElement | null) => {
  const stacked = matchesMedia(stackedPanesQuery);
  for (let element = anchor?.parentElement; element; element = element.parentElement) {
    if (element === viewport) {
      return stacked ? null : viewport;
    }
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) {
      return element;
    }
  }
  return null;
};
