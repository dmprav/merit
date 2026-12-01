import { useFormat } from "@merit/i18n/format";

import styles from "./timestamp.module.css";

/**
 * A local timestamp that keeps its machine-readable instant, for when something was submitted,
 * edited or decided. Supply `value` as an ISO instant, such as "2027-01-20T12:00:45Z". It renders a
 * time element with dateTime set to the instant and text formatted in the viewer's locale and time
 * zone (en-GB under Provider, for example "20 Jan 2027, 12:00"). It inherits the surrounding
 * typography and wraps when space is short. Use Attribution when the record also names who recorded
 * it and through which interface.
 */
export const Timestamp = ({ value }: { value: string }) => {
  const { timestamp } = useFormat();
  return (
    <time className={styles.timestamp} dateTime={value}>
      {timestamp(value)}
    </time>
  );
};

/**
 * A calendar date, such as a due date, retaining its machine-readable value. Use it for a date
 * shown as metadata; a date inside a sentence stays part of the sentence. Pass `value` as a date
 * such as "2027-02-14"; it renders a time element with dateTime set to it and the date formatted
 * for the viewer's locale.
 */
export const CalendarDate = ({ value }: { value: string }) => {
  const { calendarDate } = useFormat();

  return (
    <time className={styles.timestamp} dateTime={value}>
      {calendarDate(value)}
    </time>
  );
};
