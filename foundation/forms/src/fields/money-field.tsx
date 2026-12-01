import type { ComponentProps } from "react";

import { MoneyField } from "@merit/ui/money-field";

import type { StringField } from "./field";
import { useFieldProps } from "./use-field-props";

type FormMoneyFieldProps = Omit<
  ComponentProps<typeof MoneyField>,
  "name" | "value" | "onChange" | "onBlur" | "isInvalid" | "errorMessage" | "validationBehavior"
> & { field: StringField };

/**
 * A decimal money text field: supply `prefix`, for example `{ text: "€", label: "Euros" }`, and
 * `precisionMessage`. Supplies value, change and blur handlers and validation from the useForm
 * field, and inherits Form's pending state.
 */
export const FormMoneyField = ({ field, isDisabled, ...props }: FormMoneyFieldProps) => {
  const fieldProps = useFieldProps(field.state.meta, isDisabled);
  return (
    <MoneyField
      {...props}
      value={field.state.value}
      name={field.name}
      onChange={field.handleChange}
      onBlur={field.handleBlur}
      {...fieldProps}
    />
  );
};
