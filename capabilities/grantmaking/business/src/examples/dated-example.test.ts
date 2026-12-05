import { expect, it } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";

import {
  exampleDayOffset,
  exampleYearOffset,
  shiftCalendarDate,
  shiftCalendarDates,
  shiftInstant,
  shiftProjectPeriod,
  shiftYears,
} from "./dated-example";

it("moves the authored day to the day before seeding, whatever the time of day", () => {
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T00:00:00Z"))).toBe(-45);
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T23:59:59Z"))).toBe(-45);
  expect(shiftCalendarDate("2027-01-18", -45)).toBe("2026-12-04");
  expect(shiftInstant(new Date("2027-01-17T12:00:00Z"), -45)).toStrictEqual(
    new Date("2026-12-03T12:00:00Z"),
  );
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

it("moves year-bearing text only when funded work would start before the committee meets", () => {
  expect(exampleYearOffset("2027-03-01", "2027-01-26")).toBe(0);
  expect(exampleYearOffset("2027-03-01", "2026-12-12")).toBe(0);
  expect(exampleYearOffset("2027-03-01", "2027-02-28")).toBe(0);
  expect(exampleYearOffset("2027-03-01", "2027-03-01")).toBe(1);
  expect(exampleYearOffset("2027-03-01", "2027-11-20")).toBe(1);
  expect(exampleYearOffset("2027-03-01", "2029-04-02")).toBe(3);
  expect(shiftYears("March–August 2027", 1)).toBe("March–August 2028");
  expect(shiftYears("Local Connections 2027", 0)).toBe("Local Connections 2027");
});

it("moves a project period by whole years and leaves applications without one alone", () => {
  expect(
    shiftProjectPeriod({ submission: { projectPeriod: "March–August 2027" } }, 1),
  ).toStrictEqual({ submission: { projectPeriod: "March–August 2028" } });
  expect(shiftProjectPeriod({ submission: {} }, 1)).toStrictEqual({ submission: {} });
  expect(shiftProjectPeriod({}, 1)).toStrictEqual({});
});
