import { useId } from "react";
import {
  TextField as AriaTextField,
  Input,
  TextArea,
  type TextFieldProps as AriaTextFieldProps,
} from "react-aria-components/TextField";

import { FieldLabel, FieldFeedback, type FieldPresentationProps } from "../field-parts";
import fieldStyles from "../field.module.css";
import inputStyles from "../input.module.css";
import styles from "./text-field.module.css";

type TextFieldProps = Pick<
  AriaTextFieldProps,
  | "id"
  | "name"
  | "type"
  | "value"
  | "defaultValue"
  | "onChange"
  | "onBlur"
  | "onFocus"
  | "onKeyDown"
  | "isRequired"
  | "isReadOnly"
  | "isDisabled"
  | "isInvalid"
  | "validate"
  | "validationBehavior"
  | "maxLength"
  | "minLength"
  | "autoComplete"
  | "autoFocus"
  | "inputMode"
  | "aria-describedby"
> &
  FieldPresentationProps & {
    placeholder?: string;
    /** Fixed text inside a single-line input. isHidden hides it visually while retaining its accessible description and input focus. */
    prefix?: { text: string; label: string; isHidden?: boolean };
    multiline?: boolean;
    rows?: number;
  };

/**
 * Enter free text in one line or several, with the shared label, description, and validation
 * feedback. Use DateField, MoneyField, SearchField, or Select when the value has that shape, and
 * `@merit/forms` to connect the field to a form's validation and submission. Supply a localized
 * `label`; set isLabelHidden only when nearby text already names the field visibly. `description`
 * gives field-level guidance; `errorMessage` replaces it in the same feedback area, so short errors
 * do not shift the next control. Give empty or malformed values specific corrective messages and
 * preserve entries after a failed save. isRequired marks input needed by the current action with a
 * quiet "Required" label; leave optional fields unmarked, and read-only and disabled fields omit
 * the marker. isReadOnly is for values fixed by permissions: it keeps focus and copying on a muted
 * surface, so explain the restriction in `description`; isDisabled is for unavailable interaction.
 * isInvalid, validate and validationBehavior drive error styling. `prefix` puts a fixed unit beside
 * a single-line value; its `label` is announced with the field guidance and is never part of the
 * value. `multiline` makes a text area, with 5 rows by default, a minimum height and vertical
 * resize. It also takes value, defaultValue, onChange, type, inputMode, maxLength, minLength,
 * autoComplete, name and id.
 */
export const TextField = ({
  label,
  isLabelHidden,
  description,
  errorMessage,
  placeholder,
  prefix,
  multiline = false,
  rows = 5,
  ...props
}: TextFieldProps) => {
  const descriptionId = useId();
  const prefixId = useId();
  const generatedInputId = useId();
  const inputId = props.id ?? generatedInputId;
  const inputPrefix = multiline ? undefined : prefix;

  return (
    <AriaTextField
      {...props}
      aria-describedby={
        [
          props["aria-describedby"],
          inputPrefix ? prefixId : undefined,
          description ? descriptionId : undefined,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      className={fieldStyles.field}
    >
      {({ isInvalid }) => (
        <>
          <FieldLabel
            required={props.isRequired && !props.isReadOnly && !props.isDisabled}
            isHidden={isLabelHidden}
          >
            {label}
          </FieldLabel>
          {multiline ? (
            <TextArea
              data-invalid-focus-target={isInvalid || undefined}
              rows={rows}
              placeholder={placeholder}
              className={`${inputStyles.input} ${styles.multiline}`}
            />
          ) : inputPrefix ? (
            <div
              className={`${inputStyles.inputGroup} ${styles.prefixGroup}`}
              data-prefix-hidden={inputPrefix.isHidden || undefined}
            >
              <label
                htmlFor={inputId}
                aria-hidden="true"
                hidden={inputPrefix.isHidden}
                className={styles.prefix}
              >
                {inputPrefix.text}
              </label>
              <span id={prefixId} hidden>
                {inputPrefix.label}
              </span>
              <Input
                id={inputId}
                data-invalid-focus-target={isInvalid || undefined}
                placeholder={placeholder}
                className={inputStyles.input}
              />
            </div>
          ) : (
            <Input
              data-invalid-focus-target={isInvalid || undefined}
              placeholder={placeholder}
              className={inputStyles.input}
            />
          )}
          <FieldFeedback
            description={description}
            descriptionId={descriptionId}
            errorMessage={errorMessage}
          />
        </>
      )}
    </AriaTextField>
  );
};
