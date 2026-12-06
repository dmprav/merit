import { createElement, type ReactNode, type Ref } from "react";

import { Count } from "../../components/count/count";
import { useFrameOutline } from "../../components/dialog/frame";
import { Inline } from "../../components/layout/layout";
import { frameTreatment } from "./frame-treatment";
import styles from "./section-header.module.css";

/**
 * A section's heading with an optional count and aside, such as the section's action. Like
 * PageHeader, it owns the space before the section's content, and its actions are secondary or
 * quiet: filled buttons commit work in the content below. Levels 3 to 5 head nested subsections,
 * such as questions within a submission, keeping the document outline; levels 2 and 3 step down in
 * size and 4 and 5 are body size, so use the next level rather than skipping one for its look.
 * quiet suits the summary sections of a supporting pane, where the content matters more than the
 * headings, and keeps its row one control tall so headings line up whether or not they carry an
 * action. meta is one supporting line directly under the heading, such as a status summary of the
 * content below. headingRef lets a feature return focus to the heading after navigation within the
 * page. Supply `title`; add `count` for a count chip and `aside` for the section's action, pushed
 * to the end of the line. `level`, 2 to 5 and 2 by default, keeps the document outline and sets the
 * size, all in heading weight. emphasis="quiet" renders the heading smaller than a section heading,
 * still a heading and distinct from muted labels. `id` lets content refer to the heading. With
 * headingRef, the heading is programmatically focusable, not a control. It sets the space below
 * itself, and the title wraps rather than truncating. The frame around it sets its scale: in a
 * work pane, side panel or dialog body, levels 3 to 5 never outrank the frame's title, and in a
 * reading body they stay as large as the text they introduce. Use PageHeader for the page's own
 * title and one labelled action, and Section for the sections of a page, pane or dialog.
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
}) => {
  const { capped, readingScale } = frameTreatment(useFrameOutline().kind);

  return (
    <div
      className={styles.header}
      data-emphasis={emphasis}
      data-level={level}
      data-capped={capped || undefined}
      data-scale={readingScale ? "reading" : undefined}
    >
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
};
