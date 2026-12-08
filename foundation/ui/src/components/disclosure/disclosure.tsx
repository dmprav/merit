import { useEffect, useRef, type ReactNode } from "react";
import {
  Button,
  Disclosure as AriaDisclosure,
  DisclosurePanel,
  Heading,
} from "react-aria-components/Disclosure";

import { Count } from "../count/count";
import {
  FrameOutlineContext,
  nextHeadingLevel,
  useFrameOutline,
  type FrameOutline,
} from "../dialog/frame";
import { IconBase } from "../icon/icon-base";
import styles from "./disclosure.module.css";

/**
 * Supporting material people inspect occasionally, such as earlier versions, under a quiet heading
 * with a turning chevron before it and an optional count. Use it only for material that would
 * otherwise crowd the task; keep what a decision needs visible instead. Supply `title` and
 * `children`. `count` is part of the accessible name, such as "Earlier versions 2". Set
 * `aria-label` when several disclosures repeat the same title and each needs a distinguishable
 * name, such as "Details: Round budget changed"; it replaces the trigger's accessible name.
 * `headingLevel` overrides the heading level, which follows the section outline or defaults to h3.
 * It starts collapsed; set defaultExpanded to start open
 * and onExpandedChange to observe changes. The whole row is the trigger. The panel opens with a
 * height animation, none under reduced motion, and its content lines up with the title; set indent
 * to false for content with its own leading icons. Not for navigation or switching views: use Tabs
 * or links.
 */
export const Disclosure = ({
  title,
  count,
  "aria-label": ariaLabel,
  headingLevel,
  indent = true,
  defaultExpanded = false,
  isExpanded,
  onExpandedChange,
  children,
}: {
  title: string;
  /** How many entries the panel holds, shown beside the title. */
  count?: number;
  /** Replaces the trigger's accessible name, for repeated titles that must stay distinguishable. */
  "aria-label"?: string;
  headingLevel?: FrameOutline["level"];
  /**
   * Lines the panel up with the title. Turn off for content that must line up with rows outside
   * the disclosure, as in navigation.
   */
  indent?: boolean;
  defaultExpanded?: boolean;
  /** The caller owns the open state, such as a log entry that folds when its work is done. */
  isExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  children: ReactNode;
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const outline = useFrameOutline();
  const level = headingLevel ?? (outline.insideSection ? outline.level : 3);
  const panelOutline = outline.insideSection
    ? { ...outline, level: nextHeadingLevel[level] }
    : outline;

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }

    // React Aria may finish a collapse after the panel has reopened.
    const observer = new MutationObserver(() => {
      if (
        panel.getAttribute("aria-hidden") === "false" &&
        panel.getAttribute("hidden") === "until-found"
      ) {
        panel.removeAttribute("hidden");
      }
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, []);

  return (
    <AriaDisclosure
      className={styles.disclosure}
      defaultExpanded={defaultExpanded}
      isExpanded={isExpanded}
      onExpandedChange={onExpandedChange}
    >
      <Heading level={level} className={styles.heading}>
        <Button slot="trigger" className={styles.trigger} aria-label={ariaLabel}>
          <span>{title}</span>
          {/* The space keeps the title and count separate words in the accessible name. */}
          {count !== undefined && (
            <>
              {" "}
              <Count>{count}</Count>
            </>
          )}
          {/* Styled to come first, as a quiet cue that the section opens. */}
          <IconBase name="right" className={styles.chevron} />
        </Button>
      </Heading>
      <DisclosurePanel ref={panelRef} className={styles.panel}>
        <div className={styles.content} data-indent={indent || undefined}>
          <FrameOutlineContext value={panelOutline}>{children}</FrameOutlineContext>
        </div>
      </DisclosurePanel>
    </AriaDisclosure>
  );
};
