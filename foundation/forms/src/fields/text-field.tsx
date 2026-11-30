import type { ComponentProps } from "react";

import { TextField } from "@merit/ui/text-field";

import type { StringField } from "./field";
import { useFieldProps } from "./use-field-props";

type FormTextFieldProps = Omit<
  ComponentProps<typeof TextField>,
  | "name"
  | "value"
  | "defaultValue"
  | "onChange"
  | "isInvalid"
  | "errorMessage"
  | "validationBehavior"
> & { field: StringField };

/**
 * Field adapters that connect shared text, money, date and select controls to a useForm field's
 * value, validation and pending state. Use these inside a Form built with useForm: render each
 * within form.Field and pass its render argument as `field`. Use the plain TextField, MoneyField,
 * DateField and Select outside a shared form. Each adapter supplies the value, change and blur
 * handlers, `name`, `isInvalid`, `errorMessage` and `validationBehavior`, so do not pass those;
 * supply the remaining control props, such as label, description, isRequired and isLabelHidden.
 * Errors appear after the field is touched or the form is submitted, announced as an alert beside
 * the field, and Form then focuses the first enabled invalid control. Fields inherit Form's pending
 * state, including open select options and calendars; use isDisabled only for additional
 * restrictions. Give empty or malformed values specific corrective messages in the schema, such as
 * "Enter a title." or "Enter a valid date.", and preserve entries after an unsuccessful save.
 * FormTextField is a string field that supports multiline and rows and still calls your onBlur.
 * Field parts use space-1 gaps, and Form separates fields by space-2.
 */
export const FormTextField = ({ field, onBlur, isDisabled, ...props }: FormTextFieldProps) => {
  const { value, meta } = field.state;
  const fieldProps = useFieldProps(meta, isDisabled);

  return (
    <TextField
      {...props}
      value={value}
      name={field.name}
      onChange={field.handleChange}
      onBlur={(event) => {
        onBlur?.(event);
        field.handleBlur();
      }}
      {...fieldProps}
    />
  );
};
