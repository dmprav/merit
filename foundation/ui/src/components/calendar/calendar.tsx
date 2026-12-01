import type { ReactNode } from "react";
import {
  Calendar as AriaCalendar,
  CalendarGrid,
  CalendarCell,
  CalendarGridHeader,
  CalendarHeaderCell,
  CalendarGridBody,
} from "react-aria-components/Calendar";
import { Heading } from "react-aria-components/Heading";
import { useTranslation } from "react-i18next";

import { calendarDateInputBounds, parseCalendarDate } from "@merit/dates";

import { ButtonBase } from "../button/button-base";
import { Icon } from "../icon/icon";
import styles from "./calendar.module.css";

/**
 * An always-visible month grid for choosing a Gregorian date within ten calendar years of the
 * current year. Use DateField for ordinary date entry; use Calendar directly only when composing a
 * picker that displays it separately, as DateChoice does with DateField showCalendar={false}.
 * Supply `label`, `value` (a valid YYYY-MM-DD string or null for none; non-null values must be
 * valid dates) and `onChange`, which receives a valid date string on selection. Arrow-key
 * navigation alone moves focus but does not choose a date. Days and month navigation outside the
 * permitted range are disabled. isDisabled greys the grid and month navigation. At enlarged text
 * sizes the day grid can scroll horizontally while month navigation stays visible. A filled
 * action-colored day is selected, a dot marks today, and an underline with an inset marker
 * identifies keyboard focus.
 */
export const Calendar = ({
  value,
  onChange,
  label,
  isDisabled = false,
  autoFocus = false,
  headerActions,
}: {
  value: string | null;
  onChange: (value: string) => void;
  label: string;
  isDisabled?: boolean;
  autoFocus?: boolean;
  /** Actions displayed after month navigation. */
  headerActions?: ReactNode;
}) => {
  const { t } = useTranslation("common");

  return (
    <AriaCalendar
      aria-label={label}
      value={value ? parseCalendarDate(value) : null}
      {...calendarDateInputBounds()}
      onChange={(date) => onChange(date.toString())}
      isDisabled={isDisabled}
      autoFocus={autoFocus}
      className={styles.calendar}
    >
      <div className={styles.header}>
        <Heading className={styles.heading} />
        <div className={styles.navigation}>
          <ButtonBase slot="previous" variant="quiet" iconOnly aria-label={t("date.previousMonth")}>
            <Icon name="left" />
          </ButtonBase>
          <ButtonBase slot="next" variant="quiet" iconOnly aria-label={t("date.nextMonth")}>
            <Icon name="right" />
          </ButtonBase>
          {headerActions}
        </div>
      </div>
      <div className={styles.gridViewport}>
        <CalendarGrid className={styles.grid} weekdayStyle="short">
          <CalendarGridHeader>
            {(day) => <CalendarHeaderCell>{day.slice(0, 2)}</CalendarHeaderCell>}
          </CalendarGridHeader>
          <CalendarGridBody>
            {(date) => <CalendarCell date={date} className={styles.cell} />}
          </CalendarGridBody>
        </CalendarGrid>
      </div>
    </AriaCalendar>
  );
};
