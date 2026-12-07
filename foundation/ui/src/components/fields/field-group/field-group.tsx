import { useId, type ReactNode } from "react";

import styles from "./field-group.module.css";

/**
 * A named group of related fields inside a form, such as a reviewer's notes against each criterion
 * or an applicant's submitted PDFs. The visible legend names the group for everyone and leads its
 * fields: heavier than their medium-weight labels, with extra space above and no rule or border.
 * Use `Panel as="fieldset"` instead when the group needs a boundary of its own. `description` sits
 * under the legend and is announced with the group. Arrange the fields as direct children; the
 * group spaces them `--space-4` apart.
 *
 * The extra space above the group applies only when other content precedes it, and it adds to the
 * gap of the container the group sits in; a group that opens its container gets none.
 *
 * `actions` sit on the legend's row at inline-end, inside the group, such as a menu for the
 * section. The row grows to fit a touch-sized control and long legends wrap beside it. The group
 * is still named by the legend text alone.
 */
export const FieldGroup = ({
  legend,
  description,
  actions,
  children,
}: {
  legend: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) => {
  const descriptionId = useId();
  const titleId = useId();
  return (
    <fieldset
      className={styles.group}
      data-described={description ? "" : undefined}
      aria-describedby={description ? descriptionId : undefined}
      aria-labelledby={actions ? titleId : undefined}
    >
      {actions ? (
        <legend className={styles.legend} data-actions="">
          <span id={titleId} className={styles.title}>
            {legend}
          </span>
          {actions}
        </legend>
      ) : (
        <legend className={styles.legend}>{legend}</legend>
      )}
      {description && (
        <p id={descriptionId} className={styles.description}>
          {description}
        </p>
      )}
      <div className={styles.fields}>{children}</div>
    </fieldset>
  );
};
