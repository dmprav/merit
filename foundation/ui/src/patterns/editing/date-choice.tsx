import { useState } from "react";

import { calendarDateInputSchema, calendarDateSchema } from "@merit/dates";

import { Button } from "../../components/button/button";
import { Calendar } from "../../components/calendar/calendar";
import { DateField } from "../../components/fields/date-field/date-field";
import { Icon } from "../../components/icon/icon";
import { Tooltip } from "../../components/tooltip/tooltip";
import { isComposing } from "../../foundations/is-composing";
import styles from "./date-choice.module.css";

type DateChoiceProps = {
  value: string | null;
  label: string;
  clearLabel: string;
  applyLabel: string;
  cancelLabel: string;
  onCancel: () => void;
  invalidMessage: string;
  onChoose: (value: string | null) => void;
  isDisabled?: boolean;
};

/**
 * A calendar-date picker for one property, combining a typed date field with check and close
 * controls, a calendar, and a Clear action. Use it for a single calendar date such as a committee
 * date, presented in a PickerPopover like other small pickers; it supplies its own Cancel control.
 * Supply `value` (YYYY-MM-DD or null), `label` and `onChoose(value | null)`. Picking a day or
 * clearing commits immediately through the owning workflow, when the scope is clear, with feedback
 * and recovery such as undo; explain further consequences before commitment. Typed dates apply with
 * the check control (`applyLabel`) or Enter. The close control (`cancelLabel`) calls `onCancel`,
 * abandoning this small edit. Supply `invalidMessage` for a typed value that is not a valid date;
 * the unsuccessful choice stays visible for retry. Supply `clearLabel` for the quiet Clear action,
 * disabled when there is no date. Set isDisabled while a choice is saving or unavailable. The
 * feature owns saving, conflicts and revision-checked undo. The field takes focus on open, and
 * icon controls carry accessible names and tooltips. It composes DateField and Calendar.
 */
export const DateChoice = ({
  value,
  label,
  clearLabel,
  applyLabel,
  cancelLabel,
  onCancel,
  invalidMessage,
  onChoose,
  isDisabled = false,
}: DateChoiceProps) => {
  const [typed, setTyped] = useState(value ?? "");
  const [error, setError] = useState<string | null>(null);

  const choose = (date: string | null) => {
    setTyped(date ?? "");
    setError(null);
    onChoose(date);
  };

  const apply = () => {
    if (typed && !calendarDateInputSchema.safeParse(typed).success) {
      setError(invalidMessage);
      return;
    }
    choose(typed || null);
  };

  return (
    <div className={styles.picker}>
      <DateField
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isComposing(event.nativeEvent) || isDisabled) {
            return;
          }
          event.preventDefault();
          apply();
        }}
        label={label}
        value={typed}
        onChange={(value) => {
          setTyped(value);
          setError(null);
        }}
        showCalendar={false}
        autoFocus
        isDisabled={isDisabled}
        isInvalid={Boolean(error)}
        errorMessage={error}
        actions={
          <>
            <Tooltip content={cancelLabel}>
              <Button
                variant="quiet"
                iconOnly
                aria-label={cancelLabel}
                isDisabled={isDisabled}
                onPress={onCancel}
              >
                <Icon name="close" />
              </Button>
            </Tooltip>
            <Tooltip content={applyLabel}>
              <Button
                variant="quiet"
                iconOnly
                aria-label={applyLabel}
                isDisabled={isDisabled}
                onPress={apply}
              >
                <Icon name="check" />
              </Button>
            </Tooltip>
          </>
        }
      />
      <Calendar
        label={label}
        value={calendarDateSchema.safeParse(typed).success ? typed : null}
        onChange={choose}
        isDisabled={isDisabled}
      />
      <Button
        variant="quiet"
        isDisabled={isDisabled || (!value && !typed)}
        onPress={() => choose(null)}
      >
        {clearLabel}
      </Button>
    </div>
  );
};
