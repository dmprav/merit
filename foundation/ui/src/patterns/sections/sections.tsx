import { useId, type ReactNode, type Ref } from "react";

import {
  FrameOutlineContext,
  useFrameOutline,
  type FrameOutline,
} from "../../components/dialog/frame";
import { frameTreatment } from "../section-header/frame-treatment";
import { SectionHeader } from "../section-header/section-header";
import styles from "./sections.module.css";

/** A set of sibling sections and the trailing actions that follow them. */
export type SectionsProps = {
  /** Section elements; conditional children are fine. */
  children: ReactNode;
  /** Trailing actions for the whole set: spaced after the last section, never ruled. */
  footer?: ReactNode;
};

/** What a feature decides about a section; its frame decides the rest. */
export type SectionProps = {
  title: ReactNode;
  count?: ReactNode;
  /** One supporting line under the header, such as a status summary of the content. */
  meta?: ReactNode;
  /** Quiet or secondary controls at the end of the header row. */
  actions?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
};

/**
 * Sibling sections of a page, pane or dialog. The frame around them owns the boundary: space
 * (`--space-section`) on a page, in a reference pane and in a reading body, and a subtle rule with
 * equal space above and below in a compact work pane, side panel or dialog, where headings share
 * the size of the text under them. Supply `Section` children; anything else gets no boundary.
 * `footer` holds trailing actions for the whole set, such as starting a recommendation: it follows
 * the last section with the frame's spacing and is never ruled or a section.
 */
export const Sections = ({ children, footer }: SectionsProps) => {
  const { kind } = useFrameOutline();

  return (
    <div className={styles.sections} data-sections data-boundary={frameTreatment(kind).boundary}>
      {children}
      {footer != null && typeof footer !== "boolean" && (
        <div className={styles.footer} data-sections-footer>
          {footer}
        </div>
      )}
    </div>
  );
};

/** The heading level of a section's own sections: one lower, to h5 at most. */
const nextLevel: Record<FrameOutline["level"], FrameOutline["level"]> = { 2: 3, 3: 4, 4: 5, 5: 5 };

/**
 * One titled section. The frame decides its heading level (h2 on a page, h3 in a pane, dialog or
 * popover, one lower inside another Section, h5 at most), its emphasis (quiet in compact frames),
 * and its naming: a region named by its heading on a page and in panes, an unnamed group in a
 * dialog or popover. Supply `title`, optional `count`, one supporting `meta` line, and quiet or
 * secondary `actions` at the end of the header row; keep content flush with the heading.
 * `headingRef` lets a feature return focus to the heading. Group siblings in Sections; a lone
 * Section has no boundary of its own.
 */
export const Section = ({ title, count, meta, actions, headingRef, children }: SectionProps) => {
  const outline = useFrameOutline();
  const id = useId();
  const { level, kind, regions } = outline;

  return (
    <section className={styles.section} aria-labelledby={regions ? id : undefined} data-section>
      <SectionHeader
        id={id}
        title={title}
        count={count}
        meta={meta}
        level={level}
        emphasis={frameTreatment(kind).emphasis}
        headingRef={headingRef}
        aside={actions == null ? undefined : <div className={styles.actions}>{actions}</div>}
      />
      <FrameOutlineContext value={{ ...outline, level: nextLevel[level] }}>
        {children}
      </FrameOutlineContext>
    </section>
  );
};
