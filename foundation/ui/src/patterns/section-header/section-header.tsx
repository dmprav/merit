import { createElement, type ReactNode, type Ref } from "react";

import { Count } from "../../components/count/count";
import { Inline } from "../../components/layout/layout";
import styles from "./section-header.module.css";

/**
 * A section's heading with an optional count and aside, such as the section's action. Like
 * PageHeader, it owns the space before the section's content, and its actions are secondary or
 * quiet: filled buttons commit work in the content below. Levels 3 to 5 head nested subsections,
 * such as questions within a submission, keeping the document outline; each level steps down in
 * size, so use the next level rather than skipping one for its look. quiet suits the summary
 * sections of a supporting pane, where the content matters more than the headings, and keeps its
 * row one control tall so headings line up whether or not they carry an action. meta is one
 * supporting line directly under the heading, such as a status summary of the content below.
 * headingRef lets a feature return focus to the heading after navigation within the page. Supply
 * `title`; add `count` for a count chip and `aside` for the section's action, pushed to the end of
 * the line. `level`, 2 to 5 and 2 by default, keeps the document outline and sets the size: levels
 * 2 and 3 are the section and subsection sizes, and 4 and 5 are body size, all in heading weight.
 * emphasis="quiet" renders the heading smaller than a section heading, still a heading and distinct
 * from muted labels. `id` lets content refer to the heading. The heading is programmatically
 * focusable, not a control. It sets the space below itself, and the title wraps rather than
 * truncating. Use PageHeader for the page's own title and one labelled action.
 */
export const SectionHeader = ({
  title,
  id,
  count,
  aside,
  meta,
  level = 2,
  emphasis = "default",
  headingRef,
}: {
  title: ReactNode;
  id?: string;
  count?: ReactNode;
  aside?: ReactNode;
  meta?: ReactNode;
  level?: 2 | 3 | 4 | 5;
  emphasis?: "default" | "quiet";
  headingRef?: Ref<HTMLHeadingElement>;
}) => (
  <div className={styles.header} data-emphasis={emphasis} data-level={level}>
    <Inline gap={3} justify="between">
      {createElement(
        `h${level}`,
        { id, ref: headingRef, tabIndex: headingRef ? -1 : undefined, className: styles.title },
        title,
        count != null && (
          <>
            {" "}
            <Count>{count}</Count>
          </>
        ),
      )}
      {aside != null && (
        <div className={styles.aside} data-header-actions>
          {aside}
        </div>
      )}
    </Inline>
    {meta != null && <div className={styles.meta}>{meta}</div>}
  </div>
);
