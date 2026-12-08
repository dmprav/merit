import { useId, type ReactNode, type Ref } from "react";

import {
  FrameOutlineContext,
  nextHeadingLevel,
  useFrameOutline,
} from "../../components/dialog/frame";
import { frameTreatment } from "../section-header/frame-treatment";
import { SectionHeader } from "../section-header/section-header";
import styles from "./sections.module.css";

/** A set of sibling sections and the trailing actions that follow them. */
export type SectionsProps = {
  /** Section elements; conditional children are fine. */
  children: ReactNode;
} & (
  | {
      /** Sections stacked one after another; the default. */
      layout?: "stack";
      /** Trailing actions or a disclosure for the whole set: spaced after the last section, never ruled. */
      footer?: ReactNode;
    }
  | {
      /**
       * Parallel sections side by side in equal columns where the set is at least 36rem wide;
       * narrower, they stack with the frame's boundary. Columns take no footer: it would become a
       * column of its own.
       */
      layout: "columns";
      footer?: never;
    }
);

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
 * (`--space-section`) on a page and in a reading body, twice `--space-6` in a reference pane, whose
 * ruled entries sit closer than its sections, and a subtle rule with
 * equal space above and below in a compact work pane or dialog, where headings share
 * the size of the text under them. Supply `Section` children; anything else gets no boundary.
 * `footer` holds trailing actions or a trailing disclosure for the whole set, such as starting a
 * recommendation or earlier runs: it follows the last section with the frame's spacing and is never ruled or a section.
 * `layout="columns"` suits two or three sections read against each other, such as two versions of
 * a record: side by side where the set is at least 36rem wide, stacked with the frame's boundary
 * when not, and without a footer. The columns follow the width of the set's own container, which
 * is an inline-size container: give it a definite width, since in a content-sized flex or grid item
 * it collapses. The sections inside each column repeat across columns, so they render unnamed
 * `section` elements rather than regions.
 */
export const Sections = ({ children, footer, layout = "stack" }: SectionsProps) => {
  const outline = useFrameOutline();
  const { kind, insideSection } = outline;
  const parallel = layout === "columns";
  // Only a reference pane's own sections are set wide apart; sections nested in one keep the
  // section spacing, like the entries and subsections inside it. Parallel records are read apart
  // as whole records, so when they stack they keep the pane's wide boundary wherever they sit.
  const { boundary } = frameTreatment(kind);

  const sections = (
    <div
      className={styles.sections}
      data-sections
      data-boundary={boundary === "wide" && insideSection && !parallel ? "space" : boundary}
      data-layout={layout}
    >
      {children}
      {footer != null && typeof footer !== "boolean" && (
        <div className={styles.footer} data-sections-footer>
          {footer}
        </div>
      )}
    </div>
  );

  const content = (
    <FrameOutlineContext value={{ ...outline, parallel }}>{sections}</FrameOutlineContext>
  );

  // Columns follow the width of the set's own container, not the viewport.
  return parallel ? <div className={styles.columns}>{content}</div> : content;
};

/**
 * One titled section. The frame decides its heading level (h2 on a page and in a reference pane whose bar
 * holds a toolbar, h3 in other panes, dialogs and popovers, one lower inside another Section, h5 at most), its emphasis (quiet in compact frames),
 * and its naming: a region named by its heading on a page and in panes, an unnamed `section`
 * element, which is not a landmark, in a dialog or popover and inside a column of a columns set. Supply `title`, optional `count`, one supporting `meta` line, and quiet or
 * secondary `actions` at the end of the header row; keep content flush with the heading.
 * `headingRef` lets a feature return focus to the heading. Group siblings in Sections; a lone
 * Section has no boundary of its own.
 */
export const Section = ({ title, count, meta, actions, headingRef, children }: SectionProps) => {
  const outline = useFrameOutline();
  const id = useId();
  const { level, kind, regions, parallel } = outline;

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
      <FrameOutlineContext
        value={{
          ...outline,
          level: nextHeadingLevel[level],
          insideSection: true,
          regions: regions && !parallel,
          parallel: false,
        }}
      >
        {children}
      </FrameOutlineContext>
    </section>
  );
};

/**
 * A view headed by its own title rather than a `Section`, such as an inspected record or a detail
 * view. Renders `title` as a heading at the frame's current level and continues the outline one
 * level below it for `children`, so their `Sections` and `PersonIdentity nameAs="outline"` sit
 * under the title. Unlike a `Section` it is not a region and does not count as being inside one, so
 * a reference pane still sets those sections wide apart. `headingRef` lets a feature return focus
 * to the title.
 */
export const OutlineStep = ({
  title,
  headingRef,
  children,
}: {
  title: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) => {
  const outline = useFrameOutline();

  return (
    <>
      <SectionHeader
        title={title}
        level={outline.level}
        emphasis={frameTreatment(outline.kind).emphasis}
        headingRef={headingRef}
      />
      <FrameOutlineContext value={{ ...outline, level: nextHeadingLevel[outline.level] }}>
        {children}
      </FrameOutlineContext>
    </>
  );
};
