import { createElement, type ReactNode, type Ref } from "react";

import { useFrameOutline } from "../../components/dialog/frame";
import styles from "./timeline.module.css";

/**
 * Recorded events in order, each beside a shared rail, such as an application's history. Timeline
 * renders an ordered list: give it a `label`, for example "Application history". Order the entries
 * before rendering; the feature chooses the order. Choose a table when people compare the same
 * properties across records, and a timeline when the event and its context matter more. Page long
 * histories with PagedContent.
 */
export const Timeline = ({ label, children }: { label?: string; children: ReactNode }) => (
  <ol aria-label={label} className={styles.timeline}>
    {children}
  </ol>
);

/**
 * One recorded event: its title, an Attribution, and any reason or change that follows. titleRef
 * lets a feature return focus to the entry after navigation within the page. Each entry has a
 * `title`, an `attribution` (an Attribution: who recorded it, through which interface, and when)
 * and optional `children` for any reason or change that follows. `headingLevel` overrides the
 * title level, which follows the section or disclosure outline inside a section and otherwise
 * defaults to h3.
 */
export const TimelineEntry = ({
  title,
  attribution,
  headingLevel,
  titleRef,
  children,
}: {
  title: ReactNode;
  attribution?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  titleRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) => {
  const outline = useFrameOutline();
  const level = headingLevel ?? (outline.insideSection ? outline.level : 3);

  return (
    <li className={styles.entry}>
      <div className={styles.heading}>
        {createElement(
          `h${level}`,
          { ref: titleRef, tabIndex: titleRef ? -1 : undefined, className: styles.title },
          title,
        )}
        {attribution}
      </div>
      {children}
    </li>
  );
};
