import { useId, type ReactNode } from "react";

import styles from "./field-group.module.css";

/**
 * A named group of related fields inside a form, such as a reviewer's notes against each criterion
 * or an applicant's submitted PDFs. The visible legend names the group for everyone and leads its
 * fields: heavier than their medium-weight labels, with extra space above and no rule or border.
 * Use `Panel as="fieldset"` instead when the group needs a boundary of its own. `description` sits
 * under the legend and is announced with the group. Arrange the fields as direct children; the
 * group spaces them like the rest of the form.
 */
export const FieldGroup = ({
  legend,
  description,
  children,
}: {
  legend: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) => {
  const descriptionId = useId();
  return (
    <fieldset
      className={styles.group}
      data-described={description ? "" : undefined}
      aria-describedby={description ? descriptionId : undefined}
    >
      <legend className={styles.legend}>{legend}</legend>
      {description && (
        <p id={descriptionId} className={styles.description}>
          {description}
        </p>
      )}
      <div className={styles.fields}>{children}</div>
    </fieldset>
  );
};
