import { useId, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { hasExcessMoneyInputPrecision, moneyInput, normalizeMoneyInput } from "@merit/money/input";

import { TextField } from "../text-field/text-field";
import styles from "./money-field.module.css";

type MoneyFieldProps = Omit<
  ComponentProps<typeof TextField>,
  "value" | "defaultValue" | "onChange" | "inputMode" | "multiline" | "rows"
> & {
  value: string;
  onChange: (value: string) => void;
  precisionMessage: string;
};

/**
 * A controlled text field for decimal money amounts that rejects invalid input without rounding;
 * restored invalid values remain editable and exact. Use it for amounts such as a proposed
 * allocation, and FormMoneyField from @merit/forms with a shared form. Supply `value` as decimal
 * text and `onChange`. It accepts decimal commas and grouped paste with a decimal point, and
 * normalizes accepted values on blur. Supply `precisionMessage`, localized feedback announced
 * beside the input when an edit is rejected for excess precision. Other rejected edits announce
 * shared guidance on how to enter an amount. Supply the currency through
 * prefix, such as `{ text: "€", label: "Euros" }`; the prefix is announced but never part of the
 * value. Restored invalid values, such as 123.456, stay exact and editable until corrected; pair
 * them with isInvalid and errorMessage. The feature keeps responsibility for required amounts,
 * allowed funding positions, and save validation. It accepts the other TextField props, such as
 * label, description, isRequired, isReadOnly, isDisabled, isLabelHidden and onBlur, except
 * defaultValue, inputMode, multiline, and rows. It shares TextField's look.
 */
export const MoneyField = ({
  value,
  onChange,
  onBlur,
  precisionMessage,
  ...props
}: MoneyFieldProps) => {
  // The value the field held when it rejected a keystroke; feedback ends once the value differs.
  // A replacement with that same value is indistinguishable from no change, so feedback stays.
  const [rejection, setRejection] = useState<{ value: string; excessPrecision: boolean } | null>(
    null,
  );
  if (rejection && rejection.value !== value) {
    setRejection(null);
  }
  const { t } = useTranslation("common");
  const feedbackId = useId();
  return (
    <div className={styles.field}>
      <TextField
        {...props}
        value={value}
        inputMode="decimal"
        aria-describedby={
          [props["aria-describedby"], rejection ? feedbackId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(next) => {
          const accepted =
            moneyInput(next) ??
            (moneyInput(value) === null && removesText(value, next) ? next : null);
          if (accepted === null) {
            setRejection({ value, excessPrecision: hasExcessMoneyInputPrecision(next) });
            return;
          }
          setRejection(null);
          onChange(accepted);
        }}
        onBlur={(event) => {
          const normalized = normalizeMoneyInput(value);
          if (!props.isReadOnly && !props.isDisabled && normalized !== value) {
            onChange(normalized);
          }
          onBlur?.(event);
        }}
      />
      <span id={feedbackId} role="status" className={styles.feedback}>
        {rejection && (rejection.excessPrecision ? precisionMessage : t("invalidMoneyInput"))}
      </span>
    </div>
  );
};

const removesText = (previous: string, next: string) => {
  if (next.length >= previous.length) {
    return false;
  }
  let start = 0;
  while (start < next.length && previous[start] === next[start]) {
    start += 1;
  }
  return previous.slice(start + previous.length - next.length) === next.slice(start);
};
