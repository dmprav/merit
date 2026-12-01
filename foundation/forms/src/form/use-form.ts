import {
  revalidateLogic,
  useForm as useTanStackForm,
  useStore,
  type StandardSchemaV1,
} from "@tanstack/react-form";
import { useLayoutEffect, useRef, useState } from "react";

type FormOptions<Values> = {
  /** Captured on mount. Remount the form when switching records. */
  defaultValues: Values;
  /** Apply changes from a shared draft to the mounted editor. */
  syncValues?: boolean;
  /** Synchronous validation; transformed output is not used as form values. */
  schema: StandardSchemaV1<Values, unknown>;
  /** Receives draft edits, for example to retain them across navigation. */
  onChange?: (values: Values) => void;
  /**
   * Receives validated draft values. Parse them here to apply schema transformations
   * before saving. Return null on success or a localized failure message.
   */
  onSubmit: (values: Values) => string | null | Promise<string | null>;
  /** Localized fallback when submission throws or rejects. */
  submitErrorMessage: string;
};

export type Submission = {
  submit: () => Promise<void>;
  isSubmitting: boolean;
  error: string | null;
};

/**
 * Validates on the first submit, then on change. Pair the returned `submission` with Form. Call it
 * as `useForm({ defaultValues, schema, onSubmit, submitErrorMessage, onChange?, syncValues? })`.
 * `defaultValues` are captured on mount, so remount when switching records. `onSubmit` returns null
 * on success or a localized failure message, and `submitErrorMessage` is the fallback when it
 * throws. Repeated submissions are ignored while saving; failed saves retain values. Render each
 * field within form.Field.
 */
export const useForm = <Values>({
  defaultValues: initialValues,
  syncValues = false,
  schema,
  onChange,
  onSubmit,
  submitErrorMessage,
}: FormOptions<Values>) => {
  const [defaultValues] = useState(initialValues);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef<typeof onSubmit | null>(null);

  const form = useTanStackForm({
    defaultValues,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: schema },
    listeners: { onChange: ({ formApi }) => onChange?.(formApi.state.values) },
    onSubmit: async ({ value }) => setError(await (submitting.current ?? onSubmit)(value)),
  });

  useLayoutEffect(() => {
    if (
      syncValues &&
      initialValues !== form.state.values &&
      JSON.stringify(initialValues) !== JSON.stringify(form.state.values)
    ) {
      // Only the shared values changed. Keep local validation, field metadata and focus.
      form.baseStore.setState((current) => ({ ...current, values: initialValues }));
      void form.validate("change");
    }
  }, [form, initialValues, syncValues]);

  const issues = useStore(form.store, (state) => state.errorMap.onDynamic?.[""]);
  const submission: Submission = {
    isSubmitting,
    error: error ?? (issues?.map((issue) => issue.message).join(" ") || null),
    submit: async () => {
      // Guard before React renders the pending state, including Enter-key submissions.
      if (submitting.current) {
        return;
      }

      // Validation can yield while the editor receives a newer revision. Keep the action the person chose.
      submitting.current = onSubmit;
      setIsSubmitting(true);
      setError(null);

      try {
        await form.handleSubmit();
      } catch {
        setError(submitErrorMessage);
      }

      submitting.current = null;
      setIsSubmitting(false);
    },
  };

  return { form, submission };
};
