const dayInMilliseconds = 86_400_000;
const calendarDate = /^\d{4}-\d{2}-\d{2}$/;

const utcDay = (value: string) => Date.parse(`${value}T00:00:00Z`);

/**
 * The authored example is written as of its snapshot date. A seeded copy moves that date to the
 * day before seeding, so every prepared date has passed while the committee meeting is still ahead.
 */
export const exampleDayOffset = (authoredAsOf: string, seededAt: Date) =>
  Math.round(
    (utcDay(seededAt.toISOString().slice(0, 10)) - dayInMilliseconds - utcDay(authoredAsOf)) /
      dayInMilliseconds,
  );

export const shiftCalendarDate = (value: string, days: number) =>
  new Date(utcDay(value) + days * dayInMilliseconds).toISOString().slice(0, 10);

export const shiftInstant = (value: Date, days: number) =>
  new Date(value.getTime() + days * dayInMilliseconds);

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
      return calendarDate.test(item) ? shiftCalendarDate(item, days) : item;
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
