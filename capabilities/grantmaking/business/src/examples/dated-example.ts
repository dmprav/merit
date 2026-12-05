import { calendarDateSchema, parseCalendarDate } from "@merit/dates";

/**
 * The authored example is written as of its snapshot date. A seeded copy moves that date to the
 * day before seeding, so every prepared date has passed while the committee meeting is still ahead.
 */
export const exampleDayOffset = (authoredAsOf: string, seededAt: Date) =>
  parseCalendarDate(seededAt.toISOString().slice(0, 10))
    .subtract({ days: 1 })
    .compare(parseCalendarDate(authoredAsOf));

export const shiftCalendarDate = (value: string, days: number) =>
  parseCalendarDate(value).add({ days }).toString();

export const shiftInstant = (value: Date, days: number) =>
  new Date(value.getTime() + days * 86_400_000);

/**
 * Whole years to add to year-bearing text, such as a round title or project period, so funded work
 * still starts after the committee meets. Months stay as written, so answers that name them agree.
 */
export const exampleYearOffset = (projectsStart: string, meetingDate: string) => {
  const start = parseCalendarDate(projectsStart);
  const meeting = parseCalendarDate(meetingDate);
  return (
    meeting.year - start.year + (start.set({ year: meeting.year }).compare(meeting) > 0 ? 0 : 1)
  );
};

export const shiftYears = (text: string, years: number) =>
  text.replace(/\b\d{4}\b/g, (year) => String(Number(year) + years));

/** An application's project period moved by whole years; one without a period is unchanged. */
export const shiftProjectPeriod = <
  Application extends { submission?: { projectPeriod?: string | undefined } | undefined },
>(
  application: Application,
  years: number,
) => {
  const period = application.submission?.projectPeriod;
  return period === undefined
    ? application
    : {
        ...application,
        submission: { ...application.submission, projectPeriod: shiftYears(period, years) },
      };
};

const isPlainObject = (value: object): value is Record<string, unknown> => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Moves every calendar date in plain authored data, leaving text and value objects such as money
 * unchanged. Callers parse the result with the data's schema.
 */
export const shiftCalendarDates = (value: unknown, days: number): unknown => {
  const shift = (item: unknown): unknown => {
    if (typeof item === "string") {
      return calendarDateSchema.safeParse(item).success ? shiftCalendarDate(item, days) : item;
    }
    if (Array.isArray(item)) {
      return item.map(shift);
    }
    if (item !== null && typeof item === "object" && isPlainObject(item)) {
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, shift(entry)]));
    }
    return item;
  };

  return shift(value);
};
