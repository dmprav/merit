import styles from "./outcome-summary.module.css";

/**
 * A presentational line pairing a stated position, such as "Recommends funding", with a secondary
 * detail such as the proposed amount. Supply `title` as the stated position, in strong text, and
 * `detail` for the secondary fact, such as an amount or "No funding proposed", muted with tabular
 * numerals. The feature owns the wording: compose the title and detail from its own messages,
 * including the "not stated" cases, and format money before passing it. Keep it presentational,
 * holding no state and no actions. Use Judgment when the author, date, basis and reasoning belong
 * with the position. Title and detail wrap onto separate lines when space runs out.
 */
export const OutcomeSummary = ({ title, detail }: { title: string; detail?: string }) => (
  <div className={styles.outcome}>
    <p className={styles.outcomeTitle}>{title}</p>
    {detail && <p className={styles.detail}>{detail}</p>}
  </div>
);
