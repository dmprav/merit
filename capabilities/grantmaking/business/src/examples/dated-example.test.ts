import { expect, it } from "vite-plus/test";

import { encodeMoney, fromMinorUnits } from "@merit/money";

import { exampleDayOffset, shiftCalendarDate, shiftCalendarDates } from "./dated-example";
import { getExampleRound } from "./get-example-round";

it("moves the authored day to the day before seeding, whatever the time of day", () => {
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T00:00:00Z"))).toBe(-45);
  expect(exampleDayOffset("2027-01-18", new Date("2026-12-05T23:59:59Z"))).toBe(-45);
  expect(shiftCalendarDate("2027-01-18", -45)).toBe("2026-12-04");
  expect(shiftCalendarDate("2024-02-28", 1)).toBe("2024-02-29");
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

  expect(shifted).toEqual({
    submittedOn: "2026-11-24",
    versions: [{ date: "2026-11-30", note: "Received 2027-01-14" }],
    projectPeriod: "March–August 2027",
    amount,
  });
});

it("dates a seeded example before its seed day with the committee meeting ahead", () => {
  const seededAt = new Date("2026-12-05T08:30:00Z");
  const authored = getExampleRound();
  const seeded = getExampleRound(seededAt);

  expect(seeded.snapshotDate).toBe("2026-12-04");
  expect(seeded.meetingDate).toBe("2026-12-07");
  expect(seeded.applications.map((application) => application.submission?.submittedOn)).toEqual([
    "2026-11-24",
    "2026-11-25",
    "2026-12-03",
  ]);
  expect(encodeMoney(seeded.totals.committed)).toEqual(encodeMoney(authored.totals.committed));
  expect(seeded.title).toBe(authored.title);
});
