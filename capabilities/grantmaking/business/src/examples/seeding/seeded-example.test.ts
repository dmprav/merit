import { expect, it } from "vite-plus/test";

import { encodeRoundOverview } from "../../domain/encoding";
import { exampleEndedDecisionHistory, exampleEndedRound } from "../ended-round/example-ended-round";
import { exampleDecisionHistory } from "../example-data";
import { endedExampleApplications } from "../example-labels";
import { datedDecisions, examplePeople, seededContent } from "./seeded-example";

const [application] = encodeRoundOverview(exampleEndedRound).applications;
const people = examplePeople([exampleEndedRound]);
const contactIds = new Map(people.map((person) => [person.id, `seeded-${person.id}`]));

it("names each applicant and reviewer once per mention, as the seed creates them", () => {
  const [walkingFootball] = exampleEndedRound.applications;
  const withoutSubmission = { ...walkingFootball!, submission: undefined };
  const withoutContact = { ...walkingFootball!, contactId: null };

  expect(people).toContainEqual({
    id: walkingFootball!.contactId,
    name: "Callum Reid",
    email: undefined,
  });
  expect(people).toContainEqual({ id: expect.any(String) as string, name: "Sam Morgan" });
  expect(
    examplePeople([{ ...exampleEndedRound, applications: [withoutSubmission] }])[0],
  ).toStrictEqual({ id: walkingFootball!.contactId, name: "", email: undefined });
  expect(
    examplePeople([{ ...exampleEndedRound, applications: [withoutContact] }]).map(
      (person) => person.name,
    ),
  ).toEqual(["Sam Morgan", "Jules Patel", "Sam Morgan", "Jules Patel"]);
});

it("gives an application the workspace's record and contact IDs", () => {
  const seeded = seededContent(application!, { [application!.id]: "seeded-case" }, contactIds);

  expect(seeded.id).toBe("seeded-case");
  expect(seeded.contactId).toBe(`seeded-${application!.contactId}`);
  expect(seeded.reviews.requests.map((request) => request.contactId)).toEqual(
    application!.reviews.requests.map((request) => `seeded-${request.contactId}`),
  );
  expect(
    seededContent({ ...application!, contactId: null }, { [application!.id]: "x" }, contactIds),
  ).toMatchObject({ contactId: null });
  expect(
    seededContent(application!, { [application!.id]: "x" }, new Map([...contactIds].slice(1)))
      .contactId,
  ).toBeNull();
});

it("refuses an application without a seeded record or reviewer contact", () => {
  expect(() => seededContent(application!, {}, contactIds)).toThrow(
    `Missing seeded ID for application: ${application!.id}`,
  );
  expect(() => seededContent(application!, { [application!.id]: "x" }, new Map())).toThrow(
    "Missing seeded contact for review",
  );
});

it("dates a decision and its amendment, each recorded that afternoon", () => {
  const deferred = datedDecisions(
    exampleEndedDecisionHistory,
    endedExampleApplications.sharedAllotment,
    10,
  );

  expect(deferred).toMatchObject({
    decision: {
      outcome: "Defer",
      decisionDate: "2026-07-04",
      recordedAt: "2026-07-04T16:00:00.000Z",
    },
    decisionAmendment: {
      content: { outcome: "Fund", decisionDate: "2026-07-14" },
      recorderName: "Dana Reed",
      recordedAt: new Date("2026-07-14T16:00:00Z"),
    },
  });
  expect(
    datedDecisions(exampleEndedDecisionHistory, endedExampleApplications.filmNights, 0),
  ).not.toHaveProperty("decisionAmendment");
  expect(datedDecisions(exampleDecisionHistory, "no-such-application", 0)).toEqual({});
});
