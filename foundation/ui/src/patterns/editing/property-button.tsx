import type { ReactNode } from "react";

import { ButtonBase, type ButtonBaseProps } from "../../components/button/button-base";
import { IconBase } from "../../components/icon/icon-base";
import styles from "./property-button.module.css";

/**
 * An editable property value with a visible cue; activating the displayed value opens its editor,
 * which the feature owns along with the commitment. Supply the value as `children` and a `label`
 * naming the action and value, such as "Edit budget: €120,000"; it becomes the accessible name.
 * action="edit" shows a pencil cue for an editor; action="choose" shows a down cue for a picker
 * such as a PopoverDialog with a ChoiceList. Use PersonIdentity inside it for a person.
 * `draftLabel`, for example "Unsaved changes", marks retained unsaved changes with the shared draft
 * dot and joins the accessible name; it is not shown as text. It also accepts onPress, isDisabled,
 * autoFocus, id, ref, aria-describedby and aria-expanded. It owns wrapping, typography, spacing and
 * the muted cue. Keep these controls aligned with other property values; feature CSS arranges only
 * their container. Use InlineName for a short name and DateChoice for a calendar date. A picker
 * choice can commit immediately when its scope is clear, with feedback and recovery such as undo;
 * return focus to the trigger after choosing.
 */
export const PropertyButton = ({
  action,
  label,
  draftLabel,
  children,
  ...props
}: Pick<
  ButtonBaseProps,
  "ref" | "id" | "onPress" | "isDisabled" | "autoFocus" | "aria-describedby" | "aria-expanded"
> & {
  action: "edit" | "choose";
  label: string;
  draftLabel?: string;
  children: ReactNode;
}) => (
  <ButtonBase
    {...props}
    variant="quiet"
    className={styles.property}
    data-draft={draftLabel ? true : undefined}
    aria-label={draftLabel ? `${label} ${draftLabel}` : label}
  >
    <span className={styles.value}>{children}</span>
    <IconBase name={action === "choose" ? "down" : "edit"} className={styles.cue} />
  </ButtonBase>
);
