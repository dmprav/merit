import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type TabsProps<Id extends string> = {
  label: string;
  scrollPanels?: boolean;
  scrollBackwardLabel: string;
  scrollForwardLabel: string;
  items: readonly {
    id: Id;
    label: ReactNode;
    count?: number;
    /** Explains why the count needs attention, both to assistive technology and on hover. */
    countWarning?: string;
    content: ReactNode;
    isDisabled?: boolean;
  }[];
  selectedKey?: Id;
  defaultSelectedKey?: Id;
  onSelectionChange?: (id: Id) => void;
};

export const useTabStrip = <Id extends string>({
  items,
  selectedKey,
}: Pick<TabsProps<Id>, "items" | "selectedKey">) => {
  const rail = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const previousWidths = useRef<number[]>([]);
  const [scroll, setScroll] = useState({ overflow: false, backward: false, forward: false });

  useLayoutEffect(() => {
    const viewport = list.current;
    const container = rail.current;
    if (!viewport || !container || typeof ResizeObserver === "undefined") {
      return;
    }

    const updateEdges = (overflow: boolean) => {
      const targets = getScrollTargets(viewport);
      const backward = !!targets.backward;
      const forward = !!targets.forward;
      setScroll((previous) =>
        previous.overflow === overflow &&
        previous.backward === backward &&
        previous.forward === forward
          ? previous
          : { overflow, backward, forward },
      );
    };

    let overflowing = false;

    const measure = () => {
      if (!container.clientWidth) {
        return;
      }

      const measured = measureTabOverflow(viewport, container);
      const tabs = measured.tabs;
      overflowing = measured.overflowing;
      viewport.style.setProperty("--tab-max-width", `${viewport.clientWidth}px`);

      if (!overflowing && controls.current?.contains(document.activeElement)) {
        viewport
          .querySelector<HTMLElement>('[aria-selected="true"]')
          ?.focus({ preventScroll: true });
      }

      const widths = [
        viewport.clientWidth,
        ...tabs.map((tab) => tab.getBoundingClientRect().width),
      ];
      const resized = widths.some((width, index) => width !== previousWidths.current[index]);
      const target =
        viewport.querySelector<HTMLElement>(":focus") ??
        (resized ? viewport.querySelector<HTMLElement>('[aria-selected="true"]') : null);
      if (target) {
        revealTab(viewport, target);
      }

      previousWidths.current = widths;
      updateEdges(overflowing);
    };

    const onScroll = () => updateEdges(overflowing);

    let frame = 0;
    const observer = new ResizeObserver(() => {
      // Measuring also sizes tabs; defer those writes outside ResizeObserver delivery.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(container);
    observer.observe(viewport);

    for (const tab of viewport.querySelectorAll('[role="tab"]')) {
      observer.observe(tab);
    }

    viewport.addEventListener("scroll", onScroll, { passive: true });
    measure();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", onScroll);
    };
  }, [items, scroll.overflow]);

  useLayoutEffect(() => {
    const viewport = list.current;
    const selected = viewport?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (viewport && selected) {
      revealTab(viewport, selected);
    }
  }, [selectedKey]);

  const scrollToTab = (direction: "backward" | "forward") => {
    const viewport = list.current;
    if (!viewport || !scroll[direction]) {
      return;
    }

    const target = getScrollTargets(viewport)[direction];
    if (target) {
      revealTab(viewport, target);
    }
  };

  const revealFocusedTab = (tab: Element) => {
    // Reveal after focus handling restores the previous scroll position.
    requestAnimationFrame(() => {
      if (list.current && tab === document.activeElement) {
        revealTab(list.current, tab);
      }
    });
  };

  return { rail, list, controls, scroll, scrollToTab, revealFocusedTab };
};

const getScrollTargets = (viewport: HTMLElement) => {
  const bounds = viewport.getBoundingClientRect();
  const rtl = getComputedStyle(viewport).direction === "rtl";
  let backward: HTMLElement | undefined;
  let forward: HTMLElement | undefined;
  for (const tab of viewport.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const rect = tab.getBoundingClientRect();
    if (rtl ? rect.right > bounds.right + 1 : rect.left < bounds.left - 1) {
      backward = tab;
    }
    if (!forward && (rtl ? rect.left < bounds.left - 1 : rect.right > bounds.right + 1)) {
      forward = tab;
    }
  }

  return { backward, forward };
};

// Scroll only the strip, never the page or the application panel.
const revealTab = (viewport: HTMLElement, tab: Element) => {
  const bounds = viewport.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  const delta =
    rect.left < bounds.left
      ? rect.left - bounds.left
      : rect.right > bounds.right
        ? rect.right - bounds.right
        : 0;
  if (Math.abs(delta) > 1) {
    viewport.scrollBy({ left: delta, behavior: "instant" });
  }
};

const measureTabOverflow = (viewport: HTMLElement, container: HTMLElement) => {
  // Measure against the full rail before reserving arrow space, so controls cannot cause overflow themselves.
  viewport.style.setProperty("--tab-max-width", `${container.clientWidth}px`);
  const tabs = Array.from(viewport.querySelectorAll<HTMLElement>('[role="tab"]'));
  const gap = Number.parseFloat(getComputedStyle(viewport).columnGap) || 0;
  const width =
    tabs.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0) +
    Math.max(0, tabs.length - 1) * gap;
  const overflowing = width > container.clientWidth + 1;
  return { tabs, overflowing };
};
