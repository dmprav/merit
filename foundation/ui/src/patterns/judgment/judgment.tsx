import type { ReactNode, Ref } from "react";

import { ButtonBase } from "../../components/button/button-base";
import { IconBase, type IconName } from "../../components/icon/icon-base";
import { PersonIdentity } from "../person-identity/person-identity";
import styles from "./judgment.module.css";

type JudgmentContent = {
  /** The person, or other author, whose judgment this is. */
  author: string;
  /** A glyph in place of initials, when the author is not a person, such as Merit AI. */
  authorIcon?: IconName;
  /** Muted facts beside the author, such as when it was recorded. */
  meta?: ReactNode;
  /** The position and any amount, with the position in strong text. Omit before a judgment exists. */
  summary?: ReactNode;
  /** What the judgment was based on, as separate short spans. */
  basis?: ReactNode;
};

const JudgmentParts = ({
  as: Element,
  author,
  authorIcon,
  meta,
  summary,
  basis,
  aside,
  children,
}: JudgmentContent & { as: "div" | "span"; aside: ReactNode; children?: ReactNode }) => (
  <>
    <Element className={styles.header}>
      <span className={styles.identity}>
        <PersonIdentity name={author} icon={authorIcon} />
        {meta != null && <span className={styles.meta}>{meta}</span>}
      </span>
      {aside}
    </Element>
    {summary != null && (
      <Element className={styles.body}>
        <Element className={styles.summary}>{summary}</Element>
        {basis != null && <Element className={styles.basis}>{basis}</Element>}
        {children}
      </Element>
    )}
  </>
);

/**
 * A person's judgment, such as a recommendation or assessment: who made it and when, their position
 * and amount, its basis, and supporting reasoning. Supply `author`, shown with PersonIdentity, and
 * optional `meta` for muted facts such as the date recorded. Supply `summary` with the position in
 * strong text followed by any amount as separate spans; omit it before a judgment exists, so the
 * author stays visible and the feature states the gap, for example with Text variant="missing".
 * Supply `basis` only when it qualifies the position, such as an earlier submission version, as
 * separate short spans. Put supporting content such as reasoning in `children`; it follows the
 * summary. Put one control at the end of the author line with `action`, usually an icon-only quiet
 * Button with an accessible label such as "Edit recommendation". Use OutcomeSummary instead for a
 * position without an author.
 */
export const Judgment = ({
  action,
  children,
  ...content
}: JudgmentContent & { action?: ReactNode; children?: ReactNode }) => (
  <div className={styles.judgment}>
    <JudgmentParts as="div" aside={action} {...content}>
      {children}
    </JudgmentParts>
  </div>
);

/**
 * The same summary as a quiet control that opens the full judgment. Supply `onPress`, and `ref` to
 * restore focus. Its accessible name includes the author and summary, and a trailing chevron
 * signals that it opens. The choice outdents itself by its padding and border, so its avatar and
 * chevron meet the content edges while its hover fill reaches into the gutter; callers add no
 * margin.
 */
export const JudgmentChoice = ({
  onPress,
  ref,
  ...content
}: JudgmentContent & { onPress: () => void; ref?: Ref<HTMLButtonElement> }) => (
  <ButtonBase variant="quiet" className={styles.choice} ref={ref} onPress={onPress}>
    <JudgmentParts as="span" aside={<IconBase name="right" />} {...content} />
  </ButtonBase>
);
