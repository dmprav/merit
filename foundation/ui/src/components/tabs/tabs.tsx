import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Tab, TabList, TabPanel, Tabs as AriaTabs } from "react-aria-components/Tabs";

import { ButtonBase } from "../button/button-base";
import { Count } from "../count/count";
import { IconBase } from "../icon/icon-base";
import { AnchoredTooltipBase } from "../tooltip/tooltip-base";
import styles from "./tabs.module.css";

type TabsProps<Id extends string> = {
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

const useTabStrip = <Id extends string>({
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

/**
 * Switch between sibling sections of one page while keeping the page's context in view. Supply
 * `label`, the tab list's accessible name, and `items`: `{ id, label, content, count?,
 * countWarning?, isDisabled? }`. Tabs keep their supplied order. Supply `scrollBackwardLabel` and
 * `scrollForwardLabel`: when the row overflows, these scroll controls reveal neighboring tabs
 * without selecting them. `count` is a number kept separate from the label; zero is shown, and
 * counts are included in accessible names. Features decide what is counted. `countWarning` gives
 * the count badge an amber treatment and supplies its hover explanation and the tab's accessible
 * description; keep the underlying status visible in the panel too. Control selection with
 * `selectedKey` and `onSelectionChange`, or start from `defaultSelectedKey`. `scrollPanels` lets
 * each panel scroll independently. Left and Right move between tabs, skipping disabled ones; Tab
 * continues through the scroll controls to the panel. Long labels stay on one line with an
 * ellipsis, and the shared tooltip shows the full label only when it is cut off; counts stay
 * visible. The selected tab carries an action-colored rule over a subtle rail. The first label's
 * text aligns with the content's left edge: the tab list is outdented by the tab and label padding,
 * so hover fills extend into the gutter while the rail and the selected rule span the text. With
 * `scrollPanels`, each panel scrolls independently and remembers its scroll position per tab.
 * Panels bleed to the rail's edges, so outdented content such as table rows stays on the rail's
 * edges without scrolling sideways.
 */
export const Tabs = <Id extends string>({
  label,
  scrollPanels = false,
  scrollBackwardLabel,
  scrollForwardLabel,
  items,
  selectedKey,
  defaultSelectedKey,
  onSelectionChange,
}: TabsProps<Id>) => {
  const warningId = useId();
  const panelScroll = useRef(new Map<Id, number>());
  const { rail, list, controls, scroll, scrollToTab, revealFocusedTab } = useTabStrip({
    items,
    selectedKey,
  });

  return (
    <AriaTabs
      className={scrollPanels ? styles.scrollPanels : undefined}
      selectedKey={selectedKey}
      defaultSelectedKey={defaultSelectedKey}
      onSelectionChange={(key) => {
        const item = items.find((item) => item.id === key);
        if (item) {
          onSelectionChange?.(item.id);
        }
      }}
    >
      <div className={styles.toolbar}>
        <div ref={rail} className={styles.rail}>
          <TabList
            ref={list}
            aria-label={label}
            className={styles.list}
            data-overflow={scroll.overflow || undefined}
            data-scrolled={scroll.backward || undefined}
          >
            {items.map((item) => (
              <TabItem key={item.id} item={item} warningId={warningId} onFocus={revealFocusedTab} />
            ))}
          </TabList>
          <div ref={controls} className={styles.controls} hidden={!scroll.overflow}>
            <ButtonBase
              variant="quiet"
              iconOnly
              aria-label={scrollBackwardLabel}
              aria-disabled={!scroll.backward}
              onPress={() => scrollToTab("backward")}
            >
              <IconBase name="left" className={styles.direction} />
            </ButtonBase>
            <ButtonBase
              variant="quiet"
              iconOnly
              aria-label={scrollForwardLabel}
              aria-disabled={!scroll.forward}
              onPress={() => scrollToTab("forward")}
            >
              <IconBase name="right" className={styles.direction} />
            </ButtonBase>
          </div>
        </div>
      </div>
      {items.map((item) => (
        <TabPanel
          key={item.id}
          id={item.id}
          className={styles.panel}
          ref={(node) => {
            if (node && scrollPanels) {
              node.scrollTop = panelScroll.current.get(item.id) ?? 0;
            }
          }}
          onScroll={
            scrollPanels
              ? (event) => panelScroll.current.set(item.id, event.currentTarget.scrollTop)
              : undefined
          }
        >
          {item.content}
        </TabPanel>
      ))}
    </AriaTabs>
  );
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

const TabItem = <Id extends string>({
  item,
  warningId,
  onFocus,
}: {
  item: TabsProps<Id>["items"][number];
  warningId: string;
  onFocus: (tab: Element) => void;
}) => {
  return (
    <Tab
      id={item.id}
      isDisabled={item.isDisabled}
      aria-describedby={
        item.count != null && item.countWarning ? `${warningId}-${item.id}` : undefined
      }
      onFocus={(event) => onFocus(event.currentTarget)}
      className={styles.tab}
    >
      {({ isHovered, isFocusVisible }) => (
        <TabContent
          item={item}
          warningId={warningId}
          isHovered={isHovered}
          isFocused={isFocusVisible}
        />
      )}
    </Tab>
  );
};

/** Rendered inside the tab, where the label's real width can be measured. */
const TabContent = <Id extends string>({
  item,
  warningId,
  isHovered,
  isFocused,
}: {
  item: TabsProps<Id>["items"][number];
  warningId: string;
  /** A hovered, keyboard-focused, or tapped tab explains its label when it is cut off. */
  isHovered: boolean;
  isFocused: boolean;
}) => {
  const text = useRef<HTMLSpanElement>(null);
  const [cutOff, setCutOff] = useState<string | null>(null);

  useLayoutEffect(() => {
    const node = text.current;
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }

    const measure = () =>
      setCutOff(node.scrollWidth > node.clientWidth ? (node.textContent ?? null) : null);

    // A label can change size, or its text can change in place, as a live child updates.
    const resize = new ResizeObserver(measure);
    const mutation = new MutationObserver(measure);

    measure();
    resize.observe(node);
    mutation.observe(node, { characterData: true, childList: true, subtree: true });

    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [item.label]);

  // Touch reports neither hover nor visible focus, so a tap on a cut-off label shows it in full
  // until the next press anywhere. The tap still selects the tab, and dismissing selects nothing.
  const [isTapped, setIsTapped] = useState(false);

  useEffect(() => {
    if (!isTapped) {
      return;
    }

    const dismiss = () => setIsTapped(false);

    document.addEventListener("pointerdown", dismiss, true);

    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [isTapped]);

  return (
    <>
      <TabLabel
        item={item}
        warningId={warningId}
        text={text}
        onTap={() => setIsTapped(cutOff != null)}
      />
      <AnchoredTooltipBase
        anchorRef={text}
        content={cutOff ?? ""}
        isHovered={cutOff != null && isHovered}
        isFocused={cutOff != null && (isFocused || isTapped)}
      />
    </>
  );
};

const TabLabel = <Id extends string>({
  item,
  warningId,
  text,
  onTap,
}: {
  item: TabsProps<Id>["items"][number];
  warningId: string;
  text: Ref<HTMLSpanElement>;
  onTap: () => void;
}) => (
  <span
    className={styles.label}
    onPointerUp={(event) => {
      if (event.pointerType === "touch") {
        onTap();
      }
    }}
  >
    <span ref={text} className={styles.text}>
      {item.label}
    </span>
    {item.count != null && (
      <>
        {" "}
        <Count tone={item.countWarning ? "warning" : "neutral"} title={item.countWarning}>
          {item.count}
        </Count>
        {item.countWarning && (
          <span id={`${warningId}-${item.id}`} hidden>
            {item.countWarning}
          </span>
        )}
      </>
    )}
  </span>
);
