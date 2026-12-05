import { expect, it } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";

import { exampleDayOffset, shiftCalendarDate, shiftCalendarDates } from "./dated-example";

it("moves the authored day to the day before seeding, whatever the time of day", () => {
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T00:00:00Z"))).toBe(-45);
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T23:59:59Z"))).toBe(-45);
  expect(shiftCalendarDate("2027-01-18", -45)).toBe("2026-12-04");
});

it("shifts calendar dates in plain data and leaves text and money alone", () => {
  const amount = fromMinorUnits(2400000n);

  const shifted = shiftCalendarDates(
    {
      submittedOn: "2027-01-08",
      versions: [{ date: "2027-01-14", note: "Received 2027-01-14" }],
      projectPeriod: "March–August 2027",
      amount,
    },
    -45,
  );

  expect(shifted).toStrictEqual({
    submittedOn: "2026-11-24",
    versions: [{ date: "2026-11-30", note: "Received 2027-01-14" }],
    projectPeriod: "March–August 2027",
    amount,
  });
});
